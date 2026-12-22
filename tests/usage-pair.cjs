'use strict';
const fs = require('node:fs');

function reject(msg) { console.error('reject: ' + msg); process.exit(1); }

function validateNode(n, tag, ids) {
  if (!n || typeof n !== 'object' || Array.isArray(n)) reject(`${tag}: node not an object`);
  if (typeof n.taskId !== 'string' || !n.taskId) reject(`${tag}: missing taskId`);
  if (!n.checks || typeof n.checks !== 'object' || Array.isArray(n.checks)||!Object.keys(n.checks).length) reject(`${tag}: missing checks`);
  if (n.complete_usage !== true) reject(`${tag}: complete_usage !== true`);
  if (typeof n.run?.id !== 'string' || !n.run?.id) reject(`${tag}: missing run.id`);
  if (ids.has(n.run.id)) reject(`${tag}: duplicate run id ${n.run.id}`);
  if (!Array.isArray(n.run.children)) reject(`${tag}: run.children not array`);
  if (!n.run.t || typeof n.run.t !== 'object') reject(`${tag}: missing run.t`);
  for (const k of ['input', 'output', 'reasoning']) if (!Number.isSafeInteger(n.run.t[k])) reject(`${tag}: t.${k} unsafe number`);
  if (!n.run.t.cache || !Number.isSafeInteger(n.run.t.cache.read) || !Number.isSafeInteger(n.run.t.cache.write)) reject(`${tag}: t.cache unsafe numbers`);
  const t=n.run.t;
  if([t.input,t.output,t.reasoning,t.cache.read,t.cache.write].some(x=>x<0)) reject('negative tokens');
  for (const [id, ok] of Object.entries(n.checks)) if (typeof ok !== 'boolean') reject(`${tag}: check ${id} not boolean`);
  ids.add(n.run.id);
}

const keys=o=>JSON.stringify(Object.keys(o).sort());
function collect(rec, tag,ids) {
  const sum = { i: 0, o: 0, r: 0, cr: 0, cw: 0 }, stack = [rec];
  while (stack.length) { // iterative walk over all descendants, no recursion
    const raw=stack.pop();
    const n=raw?.id&&!raw.run?{taskId:raw.taskId??rec.taskId,checks:raw.checks,complete_usage:raw.complete_usage,run:raw}:raw;
    validateNode(n, tag, ids);
    if (n.taskId !== rec.taskId) reject(`${tag}: taskId differs at ${n.run.id}`);
    if(keys(n.checks)!==keys(rec.checks))reject('different checks');
    for(const k of Object.keys(n.checks))if(!n.checks[k])rec.checks[k]=false;
    sum.i += n.run.t.input; sum.o += n.run.t.output; sum.r += n.run.t.reasoning;
    sum.cr += n.run.t.cache.read; sum.cw += n.run.t.cache.write;
    if(!Number.isSafeInteger(Object.values(sum).reduce((a,b)=>a+b,0)))reject('overflow');
    for(const child of n.run.children)stack.push(child);
  }
  return { taskId: rec.taskId, checks: rec.checks, sum };
}

function main() {
  const [pa, pb] = process.argv.slice(2);
  if (!pa || !pb) { console.error('usage: node usage-pair.cjs <baseline.json> <candidate.json>'); process.exit(2); }
  const read = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return reject(`${p}: ${e.message}`); } };
  const ids=new Set();
  const A = collect(read(pa), 'baseline',ids), B = collect(read(pb), 'candidate',ids);
  if (A.taskId !== B.taskId) reject(`taskId differs: ${A.taskId} vs ${B.taskId}`);
  if (keys(A.checks)!==keys(B.checks)) reject('check sets differ');
  const noCache = (s) => s.i + s.o + s.r, cache = (s) => noCache(s) + s.cr + s.cw;
  const na = noCache(A.sum), ca = cache(A.sum), nb = noCache(B.sum), cb = cache(B.sum);
  const pct = ca > 0 ? (((ca - cb) / ca) * 100).toFixed(1) : '0.0';
  const regressed = Object.keys(A.checks).filter((k) => A.checks[k] === true && B.checks[k] !== true);
  console.log(`taskId: ${A.taskId}`);
  console.log(`baseline: noCache=${na} cache=${ca}`);
  console.log(`candidate: noCache=${nb} cache=${cb}`);
  console.log(`savings: ${pct}% (cache-inclusive)`);
  console.log(regressed.length ? `check regression: ${regressed.join(', ')}` : 'check regression: none');
  if (regressed.length || cb >= ca || nb>=na || !nb || !Object.values(B.checks).every(Boolean)) console.log('regression: no savings recommendation');
  else console.log(`recommend: adopt candidate, saves ${pct}%`);
}

if (require.main === module) main();
