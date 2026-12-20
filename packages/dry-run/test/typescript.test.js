// TypeScript type erasure. Run with: npm test (from packages/dry-run)
const test = require('node:test');
const assert = require('node:assert/strict');
const { trace, compileTs } = require('../dry-run.js');

const TS = `interface Point {
  x: number;
  y: number;
}
type Id = string | number;

function distance(a: Point, b: Point): number {
  const dx: number = b.x - a.x;
  return Math.sqrt(dx * dx);
}
const p2 = { x: 3, y: 4 } as Point;
const id: Id = 42;
const f = (n: number, label?: string): string => label + n;
function first<T>(list: T[]): T { return list[0]; }
console.log(distance({ x: 0, y: 0 }, p2), id, f(1, 'n'), first<number>([7]));`;

test('compileTs erases types and keeps every line in place', () => {
  const { js, erased } = compileTs(TS);
  assert.equal(js.split('\n').length, TS.split('\n').length);
  assert.equal(js.split('\n')[6], 'function distance(a, b) {');
  assert.equal(js.split('\n')[10], 'const p2 = { x: 3, y: 4 };');
  assert.equal(js.split('\n')[12], "const f = (n, label) => label + n;");
  assert.equal(js.split('\n')[13], 'function first(list) { return list[0]; }');
  assert.match(js.split('\n')[14], /first\(\[7\]\)/);
  assert.equal(js.split('\n').slice(0, 5).join('').trim(), '', 'interface and type alias leave blank lines');
  const kinds = new Set(erased.map(e => e.kind));
  for (const k of ['interface', 'type alias', 'parameter type', 'return type', 'type annotation', 'as assertion', 'optional mark', 'generic parameters', 'type arguments']) assert.ok(kinds.has(k), k);
});

test('the compiled JavaScript runs exactly like the TypeScript', () => {
  const r = trace(TS, { ts: true });
  assert.equal(r.error, null);
  assert.equal(r.steps[0].phase, 'compile');
  assert.match(r.steps[0].note, /erases \d+ pieces of type information/);
  assert.deepEqual(r.steps.at(-1).console, ['3 42 n1 7']);
  assert.deepEqual(trace(compileTs(TS).js).steps.at(-1).console, ['3 42 n1 7']);
});

test('TypeScript is a superset: plain JavaScript is valid TypeScript, not the other way round', () => {
  assert.equal(compileTs('let a = 1 < 2;\nconst b = a ? (1) : 2;').js, 'let a = 1 < 2;\nconst b = a ? (1) : 2;');
  assert.match(trace('let x: number = 1;').error.message, /Expected ";"/);
  assert.match(trace('enum Color { Red }', { ts: true }).error.message, /enum is not just a type/);
});
