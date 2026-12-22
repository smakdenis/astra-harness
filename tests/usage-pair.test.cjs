'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const CLI = path.join(__dirname, 'usage-pair.cjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-pair-'));
const t0 = (o = {}) => ({ input: 10, output: 20, reasoning: 5, cache: { read: 4, write: 1 }, ...o });
const node = (id, t, children = []) => ({ taskId: 'T1', checks: { c1: true, c2: true }, complete_usage: true, run: { id, t, children } });
const file = (name, obj) => { const p = path.join(dir, name + '.json'); fs.writeFileSync(p, JSON.stringify(obj)); return p; };
const go = (a, b) => spawnSync(process.execPath, [CLI, a, b], { encoding: 'utf8' });

test('summary: totals, savings percent, recommendation', () => {
  const a = file('s-a', node('r', t0(), [node('k', t0({ input: 5 }))]));
  const b = file('s-b', node('r2', t0({ input: 8 }), [node('k2', t0({ input: 4 }))]));
  const r = go(a, b);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /baseline: noCache=65 cache=75/);
  assert.match(r.stdout, /candidate: noCache=62 cache=72/);
  assert.match(r.stdout, /savings: 4\.0%/);
  assert.match(r.stdout, /recommend: adopt candidate/);
});

test('regression: report and no savings recommendation', () => {
  const a = file('g-a', node('r', t0()));
  const cr = go(a, file('g-b', { ...node('b', t0()), checks: { c1: false, c2: true } }));
  assert.equal(cr.status, 0);
  assert.match(cr.stdout, /check regression: c1/);
  assert.match(cr.stdout, /regression: no savings recommendation/);
  const ur = go(a, file('g-c', node('c', t0({ input: 100 }))));
  assert.match(ur.stdout, /regression: no savings recommendation/);
  assert.doesNotMatch(ur.stdout, /recommend:/);
});

test('rejects incomplete, duplicate, mismatched, unsafe records', () => {
  const base = node('r', t0());
  const cases = {
    incomplete: { ...base, complete_usage: false },
    incompleteChild: node('r',t0(),[node('k',t0()).run]),
    missingRun: { ...base, run: undefined },
    duplicateId: node('r', t0(), [node('r', t0())]),
    childTaskId: node('r', t0(), [{ ...node('k', t0()), taskId: 'T2' }]),
    taskId: { ...base, taskId: 'T2' },
    checkSet: { ...base, checks: { c1: true } },
    childCheckSet: node('r', t0(), [{ ...node('k', t0()), checks: { c1: true } }]),
    unsafeNumber: node('r', t0({ input: 2 ** 53 })),
    unsafeCache: node('r', t0({ cache: { read: 1.5, write: 0 } })),
    badCheck: { ...base, checks: { c1: 'yes', c2: true } },
  };
  for (const [name, bad] of Object.entries(cases)) {
    const r = go(file(name + '-a', node('other',t0())), file(name + '-b', bad));
    assert.notEqual(r.status, 0, name);
    assert.match(r.stderr, /reject:/, name);
  }
});
test('child regression blocks savings',()=>{
 const a=file('ca',node('a',t0({input:500})))
 const b=file('cb',node('b',t0(),[{...node('child',t0()),checks:{c1:true,c2:false}}]))
 const r=go(a,b)
 assert.equal(r.status,0)
 assert.match(r.stdout,/check regression: c2/)
 assert.doesNotMatch(r.stdout,/recommend:/)
})
