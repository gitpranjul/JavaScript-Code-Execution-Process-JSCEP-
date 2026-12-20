// Node.js runtime model: libuv phases, thread pool, OS kernel I/O. Run with: npm test (from packages/dry-run)
const test = require('node:test');
const assert = require('node:assert/strict');
const { trace } = require('../dry-run.js');

const node = src => trace(src, { runtime: 'node' });
const out = r => r.steps.at(-1).console;

test('nextTick, promises, then the libuv phases: check before a 0ms timer, then poll for I/O', () => {
  const r = node(`const fs = require('fs');
const http = require('http');
setTimeout(() => console.log('timeout'), 0);
setImmediate(() => console.log('immediate'));
fs.readFile('data.txt', 'utf8', (err, text) => console.log('file', err, text));
http.get('http://example.com', res => console.log('http', res.statusCode));
Promise.resolve().then(() => console.log('promise'));
process.nextTick(() => console.log('tick'));
console.log('sync');`);
  assert.equal(r.error, null);
  assert.deepEqual(out(r), ['sync', 'tick', 'promise', 'immediate', 'timeout', 'file null Hello from the disk', 'http 200']);
  const io = r.steps.filter(s => s.loop === 'poll' && /runs on the main thread/.test(s.note)).map(s => s.clock);
  assert.deepEqual(io, [4, 20], 'the file read takes 4ms on a thread, the socket 20ms in the kernel');
  assert.ok(r.steps.some(s => /epoll_wait/.test(s.note)), 'an idle poll phase blocks in the OS');
});

test('a file read runs on a thread-pool thread; a socket uses no thread', () => {
  const r = node(`const fs = require('fs');
const http = require('http');
fs.readFile('notes.txt', (e, t) => {});
http.get('http://x', res => {});`);
  const s = r.steps.find(st => st.node.kernel.length);
  assert.equal(s.node.threads.filter(t => t.busy).length, 1);
  assert.match(s.node.threads[0].busy, /readFile\("notes.txt"\)/);
  assert.match(s.node.kernel[0].label, /GET http:\/\/x/);
});

test('with 4 threads busy, a fifth read waits for a free thread', () => {
  const r = node(`const fs = require('fs');
for (let i = 0; i < 5; i++) { fs.readFile('data.txt', (e, t) => console.log('read', i)); }`);
  assert.equal(r.error, null);
  const full = r.steps.find(s => s.node.waiting.length === 1);
  assert.ok(full, 'one read waits');
  assert.equal(full.node.threads.filter(t => t.busy).length, 4);
  assert.deepEqual(out(r), ['read 0', 'read 1', 'read 2', 'read 3', 'read 4']);
  const times = r.steps.filter(s => s.loop === 'poll' && /thread \d has finished/.test(s.note)).map(s => s.clock);
  assert.deepEqual(times, [4, 4, 4, 4, 8], 'the fifth starts when a thread frees up');
});

test('readFileSync blocks the main thread; a missing file gives an error object to the callback', () => {
  const r = node(`const fs = require('fs');
const text = fs.readFileSync('config.json');
fs.readFile('nope.txt', (err, data) => console.log(err.code, data));
console.log(text);`);
  assert.equal(r.error, null);
  assert.deepEqual(out(r), ['{"port": 3000}', 'ENOENT undefined']);
  assert.ok(r.steps.find(s => /blocks the main thread/.test(s.note)).clock === 4);
});

test('Node-only APIs are not in the browser runtime, and unknown modules are refused', () => {
  assert.match(trace("const fs = require('fs');").error.message, /require is not defined/);
  assert.match(node("require('net');").error.message, /only 'fs' and 'http'/);
  assert.equal(trace('let a = 1;').steps.at(-1).node, null);
});
