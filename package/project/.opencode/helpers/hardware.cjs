'use strict'
// Local hardware probe and GGUF fit helper. CommonJS, Node >= 22, no dependencies.
// Read-only: os metrics, nvidia-smi query, statfs of the nearest existing parent,
// one process-list sample for an active renderer. Never throws.
const { execFile } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const GIB = 2 ** 30
const MARGIN = 1.2 // RAM/VRAM headroom: weights plus context plus fragmentation
const DISK_RESERVE_GIB = 15 // free disk to keep after placing the model
const GPU_RAM_OVERHEAD_GIB = 1 // host RAM needed while streaming weights to GPU
const LOAD_SAMPLE_MS = 120
const LOAD_BUSY = 0.6
const RENDERER = /sketchup|v(?:-| )?ray|corona|enscape|lumion|twinmotion|keyshot|redshift|octane|d5(?:[ .]?render)?|blender/i

const gib = v => (v === null || v === undefined || !Number.isFinite(v) || v < 0)
  ? null
  : Math.round((v / GIB) * 100) / 100
const num = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0) ? v : null
const delay = ms => new Promise(resolve => { setTimeout(resolve, ms) })
const run = (file, args) => new Promise(resolve => {
  if(process.platform==='win32'){
    const root=process.env.SystemRoot
    if(!root || !path.isAbsolute(root)) return resolve(null)
    file=path.join(root,'System32',file+'.exe')
  }
  execFile(file, args, { timeout: 5000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
    (error, stdout) => { resolve(error ? null : stdout) })
})
const platformName = () => process.platform === 'win32'
  ? 'windows'
  : process.platform === 'darwin' ? 'mac' : process.platform

// nvidia-smi --query-gpu=name,memory.total,memory.free --format=csv,noheader,nounits
// Memory is reported in MiB. Picks the GPU with the most free memory.
// On Apple unified memory the VRAM is the same physical pool as RAM, so it is
// never reported here and fit() never adds vram + ram on 'mac'.
async function nvidia() {
  const out = await run('nvidia-smi',
    ['--query-gpu=name,memory.total,memory.free', '--format=csv,noheader,nounits'])
  if (typeof out !== 'string') return null
  let best = null
  for (const line of out.split(/\r?\n/)) {
    const row = line.split(',').map(part => part.trim())
    if (row.length < 3) continue
    const name = row.slice(0, -2).join(',').replace(/^"|"$/g, '')
    const total = Number(row[row.length - 2])
    const free = Number(row[row.length - 1])
    if (!name || !Number.isFinite(total) || !Number.isFinite(free) || total < 0 || free < 0) continue
    if (!best || free > best.freeMib) best = { name, totalMib: total, freeMib: free }
  }
  return best
}

async function cpuLoad() {
  const before = os.cpus()
  if (!before.length) return null
  await delay(LOAD_SAMPLE_MS)
  const after = os.cpus()
  if (after.length !== before.length) return null
  let idle = 0, total = 0
  for (let i = 0; i < before.length; i++) {
    for (const key of ['user', 'nice', 'sys', 'idle', 'irq']) {
      const d = after[i].times[key] - before[i].times[key]
      if (d < 0) return null
      total += d
      if (key === 'idle') idle += d
    }
  }
  return total > 0 ? 1 - idle / total : 0
}

async function rendererActive() {
  const out = process.platform === 'win32'
    ? await run('tasklist', ['/FO', 'CSV', '/NH'])
    : await run('ps', ['-A', '-o', 'comm='])
  if (typeof out !== 'string') return false
  return out.split(/\r?\n/).some(line => RENDERER.test(line))
}

// Available bytes via statfs on the nearest existing parent of dir.
function freeDiskBytes(dir) {
  let current = path.resolve(String(dir))
  const seen = new Set()
  for (;;) {
    if (seen.has(current)) return null
    seen.add(current)
    try {
      const st = fs.statfsSync(current)
      const bytes = Number(st.bsize) * Number(st.bavail)
      if (Number.isFinite(bytes) && bytes >= 0 && Number(st.bsize) > 0) return bytes
    } catch { /* climb */ }
    const parent = path.dirname(current)
    if (parent === current) return null
    current = parent
  }
}

async function probe(dir = '.') {
  const base = (typeof dir === 'string' && dir.trim()) ? dir : '.'
  const [gpu, load, renderer] = await Promise.all([nvidia(), cpuLoad(), rendererActive()])
  const cpu = os.cpus()[0]?.model ?? null
  return {
    platform: platformName(),
    arch: os.arch(),
    cpu: cpu ? String(cpu).slice(0, 120) : null,
    ram: gib(os.totalmem()),
    // Windows: os.freemem() is the physical available memory (ullAvailPhys).
    freeRam: gib(os.freemem()),
    vram: gpu ? gib(gpu.totalMib * 2 ** 20) : null,
    freeVram: gpu ? gib(gpu.freeMib * 2 ** 20) : null,
    gpu: gpu ? gpu.name : null,
    freeDisk: gib(freeDiskBytes(base)),
    // busy: an active renderer (SketchUp/V-Ray/...) is running, or sampled CPU load is high.
    busy: renderer === true || (load !== null && load >= LOAD_BUSY),
  }
}

// hw: result of probe() (sizes in GiB). bytes: GGUF size in bytes.
// Returns {ok, reason, mode}, mode: gpu | hybrid | cpu | unified, reason null when ok.
function fit(hw, bytes) {
  const refuse = reason => ({ ok: false, reason, mode: null })
  if (!hw || typeof hw !== 'object' || Array.isArray(hw)) return refuse('hardware_unknown')
  const b = typeof bytes === 'number' ? bytes : Number(bytes)
  if (!Number.isFinite(b) || b <= 0) return refuse('bytes_unknown')
  const size = b / GIB
  const disk = num(hw.freeDisk)
  if (disk === null) return refuse('disk_unknown') // unknown disk -> refuse
  if (disk - size < DISK_RESERVE_GIB) return refuse('disk_reserve') // disk shortage -> refuse
  const ram = num(hw.ram), freeRam = num(hw.freeRam)
  const vram = num(hw.vram), freeVram = num(hw.freeVram)
  if (ram === null || freeRam === null) return refuse('ram_unknown')
  const need = Math.max(size * MARGIN, size + 1.5)
  if (freeRam < GPU_RAM_OVERHEAD_GIB) return refuse('memory')
  if (hw.platform === 'mac') {
    // Apple unified memory: one pool, vram is never added on top of ram.
    if (freeRam >= need) return { ok: true, reason: null, mode: 'unified' }
    return refuse('memory')
  }
  if (vram !== null && freeVram !== null) {
    if (freeVram >= need && freeRam >= GPU_RAM_OVERHEAD_GIB) {
      return { ok: true, reason: null, mode: 'gpu' }
    }
    if (freeVram + freeRam >= need) return { ok: true, reason: null, mode: 'hybrid' }
  }
  if (freeRam >= need) return { ok: true, reason: null, mode: 'cpu' }
  return refuse('memory')
}

module.exports = { probe, fit }
