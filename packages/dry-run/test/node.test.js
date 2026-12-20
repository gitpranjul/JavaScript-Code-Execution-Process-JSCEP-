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

test('os: boot steps and the OS\'s own I/O mechanism', () => {
  const src = "const http = require('http'); http.get('http://x', r => console.log(r.statusCode));";
  for (const [os, spawn, wait] of [['linux', 'fork', 'epoll_wait'], ['mac', 'posix_spawn', 'kevent'], ['windows', 'CreateProcessW', 'GetQueuedCompletionStatusEx']]) {
    const r = trace(src, { runtime: 'node', os });
    const boots = r.steps.filter(s => s.phase === 'boot');
    assert.equal(boots.length, 3);
    assert.match(boots[0].note, new RegExp(spawn));
    assert.ok(r.steps.some(s => s.note.includes(wait)), `${os} waits with ${wait}`);
    assert.equal(r.steps.at(-1).boot.at, r.steps.at(-1).boot.stages.length - 1);
    assert.deepEqual(out(r), ['200']);
  }
  const ts = trace('let a: number = 1;', { os: 'mac', ts: true });
  assert.deepEqual(ts.steps.map(s => s.phase).slice(0, 4), ['boot', 'boot', 'boot', 'compile']);
  assert.equal(ts.steps[3].boot.stages[ts.steps[3].boot.at], 'tsc: TS \u2192 JS');
  assert.equal(trace('1;').steps[0].boot, null);
  assert.throws(() => trace('1;', { os: 'dos' }), /os must be/);
});

test('arch: calls, returns and system-call instructions per CPU', () => {
  const src = 'function f() { return 1; } f(); console.log(2);';
  const instrs = (os, arch) => trace(src, { runtime: 'node', os, arch }).steps.map(s => s.cpu.instr).filter(Boolean);
  assert.ok(instrs('linux', 'x64').includes('call') && instrs('linux', 'x64').includes('syscall'));
  assert.ok(instrs('linux', 'arm64').includes('bl') && instrs('linux', 'arm64').includes('svc #0'));
  assert.ok(instrs('mac', 'arm64').includes('svc #0x80'));
  const write = trace(src, { runtime: 'node', os: 'linux', arch: 'arm64' }).steps.find(s => s.cpu.instr === 'svc #0');
  assert.match(write.cpu.explain, /x8 = 64 \(write\)/);
  assert.ok(!trace(src, { os: 'linux', arch: 'x64' }).steps.some(s => s.cpu.instr === 'syscall'), 'a browser tab makes no syscall');
  assert.equal(trace(src).steps[0].cpu, null);
  assert.throws(() => trace('1;', { arch: 'mips' }), /arch must be/);
});
