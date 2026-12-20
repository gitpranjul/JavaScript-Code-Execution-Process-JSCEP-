// Heap, hidden classes and garbage collection model. Run with: npm test (from packages/dry-run)
const test = require('node:test');
const assert = require('node:assert/strict');
const { trace } = require('../dry-run.js');

const varOf = (step, name) => step.stack.flatMap(f => f.scopes.flatMap(s => s.vars)).find(v => v.name === name);
const last = r => r.steps.at(-1);
// The last step that still shows global `name` (after the GEC is popped the stack is empty).
const lastWith = (r, name) => r.steps.findLast(s => varOf(s, name) && !varOf(s, name).tdz);

test('variables point at heap objects by id, and objects with the same property order share a hidden class', () => {
  const r = trace('const a = { x: 1, y: 2 };\nconst b = { x: 3, y: 4 };\nconst c = { y: 5, x: 6 };');
  assert.equal(r.error, null);
  const s = r.steps.find(st => varOf(st, 'c') && !varOf(st, 'c').tdz);
  const shape = name => s.heap.find(o => o.id === varOf(s, name).ref).shape;
  assert.equal(shape('a'), shape('b'));
  assert.notEqual(shape('a'), shape('c'));
  assert.match(r.steps.find(st => /shared with/.test(st.note)).note, /hidden class C2, shared with #\d/);
  const c2 = s.shapes.find(x => x.id === shape('a'));
  assert.deepEqual(c2, { id: 'C2', props: ['x', 'y'], parent: 'C1' });
});

test('adding a property changes the hidden class', () => {
  const r = trace('const p = { x: 1 };\np.y = 2;');
  assert.equal(r.error, null);
  assert.match(r.steps.find(s => /new property/.test(s.note)).note, /#1 gets a new property "y": its hidden class changes C1 → C2/);
  assert.equal(last(r).heap.find(o => o.id === '#1').shape, 'C2');
});

test('objects left behind by finished calls are marked, then swept by the GC', () => {
  const r = trace(`function temp() {
  const list = [1, 2, 3];
  const box = { list: list };
  return box.list.length;
}
temp();
temp();
const keep = { alive: true };`);
  assert.equal(r.error, null);
  const mark = r.steps.find(s => s.gc?.phase === 'mark');
  assert.ok(mark, 'a GC runs');
  assert.equal(mark.gc.ids.length, 4, 'two calls left an array and an object each');
  for (const id of mark.gc.ids) assert.ok(mark.heap.find(o => o.id === id).garbage);
  const sweep = r.steps[r.steps.indexOf(mark) + 1];
  assert.equal(sweep.gc.phase, 'sweep');
  for (const id of mark.gc.ids) assert.ok(!sweep.heap.some(o => o.id === id), `${id} is freed`);
  const keep = varOf(lastWith(r, 'keep'), 'keep').ref;
  assert.ok(last(r).heap.some(o => o.id === keep), 'reachable objects survive');
});

test('a closure keeps its scope alive, and survivors of two collections become old', () => {
  const r = trace(`function makeCounter() {
  let count = 0;
  return () => { count++; return count; };
}
const counter = makeCounter();
counter();
for (let i = 0; i < 6; i++) { const junk = [i]; }
counter();`);
  assert.equal(r.error, null);
  const fn = last(r).heap.find(o => o.id === varOf(lastWith(r, 'counter'), 'counter').ref);
  assert.match(fn.label, /closure keeps count = 2/);
  assert.ok(r.steps.filter(s => s.gc?.phase === 'sweep').length >= 2);
  assert.equal(fn.gen, 'old');
});

test('promises and callbacks waiting in queues are not collected', () => {
  const r = trace(`function wait(ms) { return new Promise(resolve => { setTimeout(() => resolve(ms), ms); }); }
wait(10).then(v => console.log('done', v));
for (let i = 0; i < 4; i++) { const junk = { i }; }`);
  assert.equal(r.error, null);
  assert.deepEqual(last(r).console, ['done 10']);
  const firstGc = r.steps.find(s => s.gc?.phase === 'mark');
  const collected = firstGc.heap.filter(o => firstGc.gc.ids.includes(o.id));
  assert.ok(collected.some(o => o.kind === 'object'), 'junk objects go');
  assert.ok(!collected.some(o => o.kind === 'promise' || /line 2/.test(o.label)), 'the pending promises and the waiting .then callback stay');
});
