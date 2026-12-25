'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { benchmark } = require('../package/project/.opencode/helpers/benchmark.cjs')

const BASE = 'http://127.0.0.1:8765/v1'
const MODEL = 'test/model'

const FULL = {
  extract: 'Номер: 4712, сумма 184 000 ₽, срок 14 мая 2026, статус согласовано.',
  summary: '12 февраля на складе №3 в Иркутске пожар ликвидирован за 47 минут, пострадавших нет, ущерб 2,4 млн ₽.',
  logic: '2',
  tool: '{"tool":"calendar.create_event","args":{"title":"Совещание","date":"2026-04-06"}}'
}

function pick (prompt) {
  if (prompt.includes('4712')) return FULL.extract
  if (prompt.includes('Андрея')) return FULL.logic
  if (prompt.includes('calendar.create_event')) return FULL.tool
  return FULL.summary
}

function response (content, totalTokens) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      choices: [{ message: { content } }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: totalTokens }
    })
  }
}

async function withFetch (handler, run) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return handler(url, init, calls.length)
  }
  try {
    return await run(calls)
  } finally {
    globalThis.fetch = original
  }
}

const refuse = () => {
  throw new Error('network call is not allowed in tests')
}

test('полные ответы: scores все 1.0, сумма токенов, запросы к /v1/chat/completions', async () => {
  const result = await withFetch((url, init) => response(pick(JSON.parse(init.body).messages[1].content), 80), async (calls) => {
    const out = await benchmark({ baseURL: BASE, model: MODEL })
    assert.equal(calls.length, 4)
    for (const call of calls) {
      assert.equal(call.url, 'http://127.0.0.1:8765/v1/chat/completions')
      assert.equal(call.init.method, 'POST')
      assert.equal(call.init.redirect, 'manual')
      assert.ok(call.init.signal instanceof AbortSignal)
      const body = JSON.parse(call.init.body)
      assert.equal(body.model, MODEL)
      assert.equal(body.messages.length, 2)
    }
    return out
  })
  assert.deepEqual(result.scores, { extract: 1, summary: 1, logic: 1, tool: 1 })
  assert.equal(result.tokens, 320)
  assert.equal(typeof result.ms, 'number')
  assert.ok(result.ms >= 0)
  assert.deepEqual(Object.keys(result.scores), ['extract', 'summary', 'logic', 'tool'])
})

test('частичные ответы: точные доли оценок', async () => {
  const partial = {
    extract: 'Номер 4712, срок 14 мая 2026.',
    summary: 'Пожар на складе №3 в Иркутске, пострадавших нет.',
    logic: '3',
    tool: 'инструмент не выполняю'
  }
  const result = await withFetch((url, init) => response(partial[marker(JSON.parse(init.body).messages[1].content)], 10), async () => {
    return benchmark({ baseURL: BASE, model: MODEL })
  })
  assert.equal(result.scores.extract, 0.5)
  assert.equal(result.scores.summary, 0.75)
  assert.equal(result.scores.logic, 0)
  assert.equal(result.scores.tool, 0)
  assert.equal(result.tokens, 40)
})

test('reject negated approval and truncated extraction',async()=>{
  for(const truncated of [true,false]){
    const report=await withFetch(()=>{
      const r=response(truncated?FULL.extract:FULL.extract.replace('согласовано','не согласовано'),10)
      const json=r.json
      r.json=async()=>{const data=await json(); if(truncated)data.choices[0].finish_reason='length';return data}
      return r
    },()=>benchmark({baseURL:BASE,model:MODEL}))
    assert.equal(report.scores.extract,0)
  }
})

test('wrong magnitude cannot qualify a summary',async()=>{
  const report=await withFetch(()=>response('Склад, пострадавших нет, ущерб 12,4 млрд',10),()=>benchmark({baseURL:BASE,model:MODEL}))
  assert.ok(report.scores.summary<1)
})
function marker (prompt) {
  if (prompt.includes('4712')) return 'extract'
  if (prompt.includes('Андрея')) return 'logic'
  if (prompt.includes('calendar.create_event')) return 'tool'
  return 'summary'
}

test('недопустимый baseURL отклоняется без сетевого вызова', async () => {
  const bad = [
    undefined,
    '',
    'https://127.0.0.1:8765/v1',
    'http://localhost:8765/v1',
    'http://127.0.0.1:8765',
    'http://127.0.0.1:8765/v1/api',
    'http://127.0.0.1:8765/v1?x=1'
  ]
  for (const baseURL of bad) {
    await withFetch(refuse, async (calls) => {
      await assert.rejects(benchmark({ baseURL, model: MODEL }))
      assert.equal(calls.length, 0)
    })
  }
  await withFetch(refuse, async () => {
    await assert.rejects(benchmark({ baseURL: BASE }))
  })
})

test('редирект не следует, ошибка HTTP и пустое сообщение отклоняются', async () => {
  await withFetch(() => ({ ok: false, status: 302, json: async () => ({}) }), async (calls) => {
    await assert.rejects(benchmark({ baseURL: BASE, model: MODEL }), /redirect is not allowed: HTTP 302/)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].init.redirect, 'manual')
  })
  await withFetch(() => ({ ok: false, status: 500, json: async () => ({}) }), async () => {
    await assert.rejects(benchmark({ baseURL: BASE, model: MODEL }), /HTTP 500/)
  })
  await withFetch(() => ({ ok: true, status: 200, json: async () => ({ choices: [{}] }) }), async () => {
    await assert.rejects(benchmark({ baseURL: BASE, model: MODEL }), /no message content/)
  })
})

test('ошибка сети и таймаут пробрасываются', async () => {
  await withFetch(() => {
    const err = new Error('aborted')
    err.name = 'AbortError'
    throw err
  }, async () => {
    await assert.rejects(benchmark({ baseURL: BASE, model: MODEL }), /aborted/)
  })
})
