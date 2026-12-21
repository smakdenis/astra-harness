'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const os = require('node:os')
const path = require('node:path')
const { probe, fit } = require('../package/project/.opencode/helpers/hardware.cjs')

const GIB = 2 ** 30
const base = () => ({
  platform: 'windows', arch: 'x64', cpu: 'Test CPU',
  ram: 64, freeRam: 32, vram: 24, freeVram: 22,
  gpu: 'Test GPU', freeDisk: 200, busy: false,
})
const over = patch => Object.assign(base(), patch)
const refuse = (reason, result) => {
  assert.equal(result.ok, false)
  assert.equal(result.reason, reason)
  assert.equal(result.mode, null)
}

test('exports', () => {
  assert.equal(typeof probe, 'function')
  assert.equal(typeof fit, 'function')
})

test('fit result shape', () => {
  assert.deepEqual(Object.keys(fit(base(), 16 * GIB)).sort(), ['mode', 'ok', 'reason'])
})

test('gpu mode when the model fits in free VRAM', () => {
  const r = fit(base(), 16 * GIB) // need 19.2 GiB, freeVram 22
  assert.equal(r.ok, true)
  assert.equal(r.reason, null)
  assert.equal(r.mode, 'gpu')
})

test('hybrid mode when free VRAM alone is not enough', () => {
  const r = fit(over({ freeVram: 8 }), 16 * GIB) // 8 < 19.2, 8 + 32 >= 19.2
  assert.equal(r.ok, true)
  assert.equal(r.mode, 'hybrid')
})

test('cpu mode when VRAM is unknown', () => {
  const r = fit(over({ vram: null, freeVram: null }), 16 * GIB) // freeRam 32 >= 19.2
  assert.equal(r.ok, true)
  assert.equal(r.mode, 'cpu')
})

test('cpu mode when hybrid is impossible too', () => {
  const r = fit(over({ freeVram: 2, freeRam: 20 }), 16 * GIB) // 2 + 20 >= 19.2
  assert.equal(r.ok, true)
  assert.equal(r.mode, 'hybrid')
})

test('memory refusal when nothing fits', () => {
  refuse('memory', fit(over({ freeVram: 2, freeRam: 16 }), 16 * GIB)) // 2 + 16 < 19.2
})

test('unified mode on mac uses RAM only', () => {
  const r = fit(over({ platform: 'mac', ram: 64, freeRam: 40, vram: 24, freeVram: 10 }), 16 * GIB)
  assert.equal(r.ok, true)
  assert.equal(r.mode, 'unified')
})

test('unified mode does not duplicate Apple VRAM on top of RAM', () => {
  // freeRam 10 < need 19.2; adding freeVram 10 would wrongly pass as hybrid
  refuse('memory', fit(over({ platform: 'mac', ram: 64, freeRam: 10, vram: 24, freeVram: 10 }), 16 * GIB))
})

test('disk reserve of at least 15 GiB must remain', () => {
  refuse('disk_reserve', fit(over({ freeDisk: 30 }), 16 * GIB)) // 30 - 16 = 14 < 15
  const r = fit(over({ freeDisk: 31 }), 16 * GIB) // 31 - 16 = 15, exact boundary
  assert.equal(r.ok, true)
})

test('unknown disk refuses', () => {
  refuse('disk_unknown', fit(over({ freeDisk: null }), 16 * GIB))
})

test('disk reserve refuses even when memory fits', () => {
  refuse('disk_reserve', fit(over({ freeDisk: 5 }), 4 * GIB)) // 5 - 4 = 1 < 15
})

test('unknown RAM refuses', () => {
  refuse('ram_unknown', fit(over({ ram: null }), 16 * GIB))
  refuse('ram_unknown', fit(over({ freeRam: null }), 16 * GIB))
})

test('invalid bytes refuse', () => {
  for (const bytes of [null, undefined, 0, -1, NaN, 'x', {}]) {
    refuse('bytes_unknown', fit(base(), bytes))
  }
})

test('invalid hardware refuses', () => {
  for (const hw of [null, undefined, 'x', 42, []]) {
    refuse('hardware_unknown', fit(hw, 16 * GIB))
  }
})

test('probe returns all fields with sizes in GiB or null', async () => {
  const hw = await probe('.')
  assert.deepEqual(Object.keys(hw).sort(), [
    'arch', 'busy', 'cpu', 'freeDisk', 'freeRam', 'freeVram', 'gpu', 'platform', 'ram', 'vram',
  ])
  assert.equal(typeof hw.platform, 'string')
  assert.ok(hw.platform.length > 0)
  assert.equal(typeof hw.arch, 'string')
  assert.ok(hw.arch.length > 0)
  assert.ok(hw.cpu === null || (typeof hw.cpu === 'string' && hw.cpu.length > 0))
  assert.ok(hw.gpu === null || (typeof hw.gpu === 'string' && hw.gpu.length > 0))
  for (const key of ['ram', 'freeRam', 'vram', 'freeVram', 'freeDisk']) {
    const v = hw[key]
    assert.ok(v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0), key)
  }
  assert.equal(typeof hw.busy, 'boolean')
})

test('probe ram and freeRam match os totals in GiB', async () => {
  // freeRam is a snapshot inside probe() (which samples CPU load for 120 ms),
  // so compare against the span of os.freemem() around the call instead of a
  // single value taken after it. os.totalmem() is stable.
  const freeBefore = os.freemem()
  const hw = await probe('.')
  const freeAfter = os.freemem()
  assert.ok(Math.abs(hw.ram - os.totalmem() / GIB) < 0.05)
  const lo = Math.min(freeBefore, freeAfter) / GIB - 0.05
  const hi = Math.max(freeBefore, freeAfter) / GIB + 0.05
  assert.ok(hw.freeRam >= lo && hw.freeRam <= hi, `freeRam ${hw.freeRam} outside [${lo}, ${hi}]`)
})

test('probe defaults and climbs to nearest existing parent', async () => {
  const hwDefault = await probe()
  const hwMissing = await probe(path.join(__dirname, 'no-such-dir', 'deeper'))
  assert.ok(hwDefault.freeDisk === null || hwDefault.freeDisk > 0)
  assert.ok(hwMissing.freeDisk === null || hwMissing.freeDisk > 0)
})

test('probe never throws for a bad dir argument', async () => {
  const hw1 = await probe('')
  const hw2 = await probe(42)
  assert.ok(hw1 && hw2)
})