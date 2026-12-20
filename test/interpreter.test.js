// Run with: node --test test/interpreter.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { trace } = require('../js/interpreter.js');

const out = src => { const r = trace(src); assert.equal(r.error, null, r.error && r.error.message); return r.steps.at(-1).console; };

test('the JSCEP diagram example matches its 12-step dry-run table', () => {
  const r = trace(`let val1 = 10;
let val2 = 5;
function addNum(num1, num2) {
  let total = num1 + num2;
  return total;
}
let result1 = addNum(val1, val2);
let result2 = addNum(10, 2);
console.log(result1);
console.log(result2);`);
  assert.equal(r.error, null);
  const first = r.steps[0].stack[0].scopes[0].vars;
  assert.deepEqual(first.find(v => v.name === 'addNum'), { name: 'addNum', kind: 'function', tdz: false, value: 'ƒ addNum' });
  assert.ok(first.find(v => v.name === 'val1').tdz, 'let starts in the TDZ');
  const pushed = r.steps.find(s => s.stack.some(f => f.name === 'addNum #2'));
  assert.ok(pushed, 'second call gets its own FEC');
  assert.ok(r.steps.some(s => s.stack.at(-1)?.name === 'console.log'), 'console.log appears on the stack');
  assert.deepEqual(r.steps.at(-1).console, ['15', '12']);
});

test('event loop order: sync, then microtasks, then tasks', () => {
  assert.deepEqual(out(`console.log('A');
setTimeout(() => console.log('B'), 0);
Promise.resolve().then(() => console.log('C'));
queueMicrotask(() => console.log('D'));
console.log('E');`), ['A', 'E', 'C', 'D', 'B']);
});

test('timers fire by delay, then by order', () => {
  assert.deepEqual(out(`setTimeout(() => console.log('slow'), 100);
setTimeout(() => console.log('fast'), 10);
setTimeout(() => console.log('fast2'), 10);`), ['fast', 'fast2', 'slow']);
});

test('var vs let in a loop with setTimeout', () => {
  assert.deepEqual(out('for (var i = 0; i < 3; i++) { setTimeout(() => console.log(i), 0); }'), ['3', '3', '3']);
  assert.deepEqual(out('for (let i = 0; i < 3; i++) { setTimeout(() => console.log(i), 0); }'), ['0', '1', '2']);
});

test('new Promise resolved inside a timer, chained thens', () => {
  assert.deepEqual(out(`const p = new Promise(resolve => { setTimeout(() => resolve(5), 50); });
p.then(v => v * 2).then(v => console.log(\`got \${v}\`));
console.log('waiting');`), ['waiting', 'got 10']);
});

test('closures, arrays, objects, loops', () => {
  assert.deepEqual(out(`function counter() { let n = 0; return () => { n++; return n; }; }
const next = counter(); next(); next();
const nums = [1, 2, 3].map(x => x * x);
const user = { name: 'Asha', tags: nums };
let sum = 0;
for (const x of nums) sum += x;
let k = 0;
while (k < 10) { k++; if (k === 2) continue; if (k > 3) break; }
console.log(next(), nums.join('-'), user.name, sum, k, typeof next);`), ['3 1-4-9 Asha 14 4 function']);
});

test('errors stop with a line number and keep the steps so far', () => {
  let r = trace('console.log(x);\nlet x = 1;');
  assert.match(r.error.message, /before initialization/);
  assert.equal(r.error.line, 1);
  r = trace('const a = 1;\na = 2;');
  assert.match(r.error.message, /constant/);
  assert.equal(r.error.line, 2);
  r = trace('while (true) {}', { maxSteps: 50 });
  assert.match(r.error.message, /endless loop/);
  r = trace('async function f() {}');
  assert.match(r.error.message, /not supported/);
  r = trace('let s = "open');
  assert.match(r.error.message, /never closed/);
  r = trace('function f() { return f(); }\nf();');
  assert.match(r.error.message, /call stack size/);
});
