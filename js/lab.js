/* Dry Run Lab UI: traces the editor's code with JSCEPDryRun and animates each recorded step. */
(() => {
'use strict';
const { trace, compileTs } = window.JSCEPDryRun;
const $ = id => document.getElementById(id);
const el = Object.fromEntries(['code', 'gutter', 'hl', 'note', 'count', 'scrub', 'stack', 'webapis', 'micro', 'tasks',
  'console', 'runtime', 'os', 'boot', 'boot-os', 'poller', 'arch', 'cpu-arch', 'cpu-sp', 'cpu-frames', 'cpu-instr', 'cpu-explain', 'cpu-name', 'web-title', 'task-h', 'node-panel', 'phases', 'ticks', 'pollq', 'immediates', 'threads', 'waiting', 'kernel', 'ts', 'compiled', 'js-out', 'erased-sum', 'heap', 'shapes', 'gc-banner', 'loop', 'loop-text', 'error', 'play', 'speed', 'speed-out', 'dbg-status', 'd-resume', 'd-over', 'd-into', 'd-out', 'd-clear', 'sample', 'first', 'prev', 'next', 'last'].map(id => [id, $(id)]));
const LINE_H = 22, PAD = 10, STORE = 'jscep-lab-code', TS_STORE = 'jscep-lab-ts', RT_STORE = 'jscep-lab-runtime', OS_STORE = 'jscep-lab-os', ARCH_STORE = 'jscep-lab-arch';
const reduced = matchMedia('(prefers-reduced-motion: reduce)');

const SAMPLES = [
  { name: 'JSCEP diagram example', code: `let val1 = 10;
let val2 = 5;

function addNum(num1, num2) {
  let total = num1 + num2;
  return total;
}

let result1 = addNum(val1, val2);
let result2 = addNum(10, 2);

console.log(result1);
console.log(result2);` },
  { name: 'Event loop: who prints first?', code: `console.log('1: sync start');

setTimeout(() => {
  console.log('5: timeout (task queue)');
}, 0);

Promise.resolve().then(() => {
  console.log('3: promise (microtask)');
});

queueMicrotask(() => console.log('4: queueMicrotask'));

console.log('2: sync end');` },
  { name: 'var vs let in a loop', code: `for (var i = 0; i < 3; i++) {
  setTimeout(() => console.log('var i =', i), 0);
}

for (let j = 0; j < 3; j++) {
  setTimeout(() => console.log('let j =', j), 0);
}` },
  { name: 'Closure counter', code: `function makeCounter() {
  let count = 0;
  return function increment() {
    count++;
    return count;
  };
}

const counter = makeCounter();
counter();
counter();
console.log('count is', counter());` },
  { name: 'Promise + timer', code: `function wait(ms, value) {
  return new Promise(resolve => {
    setTimeout(() => resolve(value), ms);
  });
}

wait(100, 21)
  .then(n => n * 2)
  .then(n => console.log(\`answer: \${n}\`));

console.log('waiting...');` },
  { name: 'Heap, hidden classes and GC', code: `function makePoint(x, y) {
  const p = { x: x, y: y };
  return p;
}

const a = makePoint(1, 2);
const b = makePoint(3, 4);   // same hidden class as a
const c = { y: 5, x: 6 };    // other order: other hidden class
a.z = 7;                     // new property: a changes class

function temp() {
  const list = [1, 2, 3];
  const box = { list: list };
  return box.list.length;
}

temp();
temp();                      // leaves garbage behind: GC runs
console.log(a.x + b.x);` },
  { name: 'TypeScript \u2192 JavaScript', ts: true, code: `// TypeScript = JavaScript + types.
// tsc erases the types; V8 only runs the JavaScript.
interface Point {
  x: number;
  y: number;
}

type Id = string | number;

function distance(a: Point, b: Point): number {
  const dx: number = b.x - a.x;
  const dy: number = b.y - a.y;
  return Math.sqrt(dx * dx + dy * dy);
}

const start: Point = { x: 0, y: 0 };
const end = { x: 3, y: 4 } as Point;
const id: Id = 42;

console.log(distance(start, end), id);` },
  { name: 'Node.js: libuv phases + OS', runtime: 'node', code: `const fs = require('fs');
const http = require('http');

console.log('1. main script starts');

setTimeout(() => console.log('timers phase: setTimeout'), 0);
setImmediate(() => console.log('check phase: setImmediate'));

fs.readFile('data.txt', 'utf8', (err, text) => {
  console.log('poll phase: file read on a thread ->', text);
});

http.get('http://example.com', res => {
  console.log('poll phase: socket ready via the OS ->', res.statusCode);
});

Promise.resolve().then(() => console.log('microtask: promise'));
process.nextTick(() => console.log('nextTick: before promises'));

console.log('2. main script ends');` },
  { name: 'Node.js: thread pool (4 threads)', runtime: 'node', code: `const fs = require('fs');

// libuv has 4 threads for file I/O.
// 5 reads: the 5th waits for a free thread.
for (let i = 1; i <= 5; i++) {
  fs.readFile('data.txt', (err, text) => {
    console.log('read', i, 'done');
  });
}

// The sync version blocks the main thread instead.
const config = fs.readFileSync('config.json');
console.log('readFileSync gave:', config);` },
  { name: 'Hoisting and the TDZ', code: `console.log(typeof greet);
console.log(hoisted);

var hoisted = 'now set';

function greet() {
  return 'hi';
}

console.log(later);
let later = 'never reached';` },
];

let steps = [], at = 0, playing = 0, typing = 0;
const breakpoints = new Set();
let pausePoints = new Set(); // step indexes where execution arrives on a breakpoint line

// Small DOM builder: text always goes in through textContent, never as markup.
function h(tag, cls, ...kids) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  for (const k of kids) n.append(k);
  return n;
}

// ---- editor
// Line numbers are buttons: a click sets or removes a breakpoint, as in DevTools.
function gutter() {
  const n = el.code.value.split('\n').length;
  for (const b of breakpoints) if (b > n) breakpoints.delete(b);
  el.gutter.replaceChildren(...Array.from({ length: n }, (_, i) => {
    const b = h('button', 'ln', String(i + 1));
    b.type = 'button';
    b.dataset.line = i + 1;
    markBreakpoint(b);
    return b;
  }));
}
function markBreakpoint(b) {
  const on = breakpoints.has(+b.dataset.line);
  b.classList.toggle('bp', on);
  b.setAttribute('aria-pressed', on);
  b.setAttribute('aria-label', `Line ${b.dataset.line}: ${on ? 'remove' : 'set'} breakpoint`);
}
el.gutter.addEventListener('click', e => {
  const b = e.target.closest('.ln');
  if (!b) return;
  const line = +b.dataset.line;
  if (!breakpoints.delete(line)) breakpoints.add(line);
  markBreakpoint(b);
  findPausePoints();
  if (steps.length) show(at);
});
function placeHighlight(line, isError) {
  el.hl.hidden = !line;
  el.hl.classList.toggle('err', !!isError);
  if (!line) return;
  const top = PAD + (line - 1) * LINE_H;
  const { scrollTop, clientHeight } = el.code;
  if (top < scrollTop || top + LINE_H > scrollTop + clientHeight) el.code.scrollTop = top - clientHeight / 3;
  el.hl.style.top = `${top - el.code.scrollTop}px`;
}
el.code.addEventListener('scroll', () => {
  el.gutter.scrollTop = el.code.scrollTop;
  const s = steps[at]; if (s) placeHighlight(s.line, s.phase === 'error');
});
el.code.addEventListener('input', () => {
  gutter();
  localStorage.setItem(STORE, el.code.value);
  syncSampleName();
  clearTimeout(typing);
  typing = setTimeout(retrace, 400);
});
el.code.addEventListener('keydown', e => { // Tab indents instead of leaving the editor
  if (e.key !== 'Tab' || e.shiftKey) return;
  e.preventDefault();
  el.code.setRangeText('  ', el.code.selectionStart, el.code.selectionEnd, 'end');
  el.code.dispatchEvent(new Event('input'));
});

// ---- samples
SAMPLES.forEach((s, i) => el.sample.add(new Option(s.name, i)));
el.sample.add(new Option('Your code', 'own'));
// JavaScript mode rejects type syntax; if the code reads as TypeScript, say so (TS is a superset of JS, not the reverse).
function tsHint() {
  if (el.ts.checked) return '';
  try { return compileTs(el.code.value).erased.length ? '. This looks like TypeScript: switch on "TypeScript" so tsc erases the types first.' : ''; } catch { return ''; }
}
function runtimeHint(message) {
  return el.runtime.value === 'browser' && /^(require|process|setImmediate) is not defined/.test(message)
    ? '. This is a Node.js API: switch the runtime to Node.js.' : '';
}
function syncSampleName() {
  const i = SAMPLES.findIndex(s => s.code === el.code.value);
  el.sample.value = i < 0 ? 'own' : String(i);
}
el.sample.addEventListener('change', () => {
  if (el.sample.value === 'own') return;
  el.code.value = SAMPLES[+el.sample.value].code;
  el.ts.checked = !!SAMPLES[+el.sample.value].ts;
  el.runtime.value = SAMPLES[+el.sample.value].runtime || 'browser';
  localStorage.setItem(STORE, el.code.value);
  localStorage.setItem(TS_STORE, el.ts.checked ? '1' : '');
  localStorage.setItem(RT_STORE, el.runtime.value);
  gutter(); retrace();
});
el.ts.addEventListener('change', () => { localStorage.setItem(TS_STORE, el.ts.checked ? '1' : ''); retrace(); });
el.runtime.addEventListener('change', () => { localStorage.setItem(RT_STORE, el.runtime.value); retrace(); });
el.os.addEventListener('change', () => { localStorage.setItem(OS_STORE, el.os.value); retrace(); });
el.arch.addEventListener('change', () => { localStorage.setItem(ARCH_STORE, el.arch.value); retrace(); });

// TypeScript mode: show the JavaScript that tsc's type erasure leaves, line for line.
function showCompiled() {
  el.compiled.hidden = !el.ts.checked;
  if (!el.ts.checked) return;
  let out;
  try { out = compileTs(el.code.value); } catch { el.compiled.hidden = true; return; }
  el['js-out'].replaceChildren(...out.js.split('\n').map(text => h('li', '', text || '\u00A0')));
  const n = out.erased.length;
  el['erased-sum'].textContent = n
    ? `Erased ${n} piece${n === 1 ? '' : 's'} of type information: ${[...new Set(out.erased.map(e => e.kind))].join(', ')}. Nothing here is type-checked.`
    : 'No types to erase: this is already plain JavaScript, which is also valid TypeScript.';
}

// ---- tracing and rendering
function retrace() {
  stop();
  let r;
  showCompiled();
  try { r = trace(el.code.value, { ts: el.ts.checked, runtime: el.runtime.value, os: el.os.value, arch: el.arch.value }); } catch (e) { r = { steps: [], error: { message: `Internal error in the dry run: ${e.message}`, line: 0 } }; }
  steps = r.steps;
  findPausePoints();
  el.error.hidden = !r.error;
  if (r.error) el.error.textContent = (r.error.line ? `Line ${r.error.line}: ${r.error.message}` : r.error.message) + tsHint() + runtimeHint(r.error.message);
  el.scrub.max = Math.max(steps.length - 1, 0);
  show(0);
}

// Keyed list: items that stay keep their node, new ones animate in, removed ones animate out.
// `sig` says when an item's content changed; `fill` builds its children.
function renderList(box, items, keyOf, sig, fill) {
  const live = new Map([...box.children].filter(n => !n.classList.contains('leave')).map(n => [n.dataset.key, n]));
  let prev = null;
  for (const it of items) {
    const key = keyOf(it), s = sig(it);
    let node = live.get(key);
    if (node) live.delete(key);
    else {
      node = h('li', 'item enter');
      node.dataset.key = key;
      node.addEventListener('animationend', () => node.classList.remove('enter'), { once: true });
    }
    if (node.dataset.sig !== s) { node.replaceChildren(...fill(it)); node.dataset.sig = s; }
    const ref = prev ? prev.nextSibling : box.firstChild;
    if (node !== ref) box.insertBefore(node, ref);
    prev = node;
  }
  for (const node of live.values()) {
    if (reduced.matches) { node.remove(); continue; }
    node.classList.add('leave');
    const gone = () => node.remove();
    node.addEventListener('animationend', gone, { once: true });
    setTimeout(gone, 700); // in case the animation never runs (hidden tab)
  }
  box.classList.toggle('is-empty', items.length === 0);
}
const textList = (box, items, keyOf, text) => renderList(box, items, keyOf, text, it => [text(it)]);

const LOOP_TEXT = {
  boot: 'Process start: the OS is setting up the process, so the event loop has not started.',
  compile: 'Compile time: nothing runs yet, so the event loop has not started.',
  nextTick: 'nextTick queue: Node runs these before any promise microtask.',
  timers: 'libuv timers phase: callbacks of due timers run.',
  poll: 'libuv poll phase: run finished I/O callbacks, or wait in the OS for the next event.',
  check: 'libuv check phase: setImmediate callbacks run.',
  sync: 'Running synchronous code. The event loop waits until the call stack is empty.',
  micro: 'Microtask checkpoint: every microtask runs before the next task.',
  timer: 'A timer finished: its callback joins the Task Queue.',
  task: 'The event loop picked the next task from the Task Queue.',
  idle: 'Call stack is empty: the event loop checks the queues.',
  done: 'Idle: nothing left to run.',
  error: 'Stopped by an error.',
};

// A heap id; pointing at it lights up the object in the Heap panel.
function refChip(id) {
  const c = h('span', 'ref', id);
  c.dataset.ref = id;
  return c;
}
document.addEventListener('pointerover', e => {
  const id = e.target.closest?.('[data-ref]')?.dataset.ref;
  for (const li of el.heap.children) li.classList.toggle('hot', li.dataset.key === id);
});

function heapCard(o) {
  const tags = [h('span', 'hid', o.id), h('span', 'tag', o.kind)];
  if (o.shape) tags.push(h('span', 'tag shape', `hidden class ${o.shape}`));
  tags.push(h('span', `tag gen-${o.gen}`, `${o.gen} gen`));
  const kids = [h('div', 'heap-tags', ...tags), h('div', 'heap-label', o.label)];
  if (o.refs.length) kids.push(h('div', 'heap-refs', 'points to ', ...o.refs.flatMap((r, i) => (i ? [', ', refChip(r)] : [refChip(r)]))));
  if (o.garbage) kids.push(h('div', 'heap-garbage', 'unreachable: garbage, waiting for the GC'));
  return kids;
}

const GC_BANNER = {
  mark: 'GC mark phase: everything reachable from the roots is marked; the red objects are garbage',
  sweep: 'GC sweep phase: garbage memory is freed',
};

// One variable in the diagram's notation: `let val1--> uninitialized;`, `addNum(){}--> definition (stored in Heap);`
function varLine(v, changed) {
  const cls = `var${v.tdz ? ' tdz' : ''}${changed.includes(v.name) ? ' changed' : ''}`;
  if (v.kind === 'function') return h('div', cls, h('b', '', `${v.name}(){}`), '--> ', h('span', '', 'definition (stored in Heap)'), ';');
  const kind = v.kind === 'param' ? '' : `${v.kind} `;
  const value = v.ref ? [refChip(v.ref), ' ', h('span', '', v.value)] : [h('span', '', v.tdz ? 'uninitialized' : v.value)];
  return h('div', cls, h('i', '', kind), h('b', '', v.name), '--> ', ...value, ';');
}

// A context drawn like the JSCEP map's Call-Stack section. Stage 1 = the step it was pushed (creation), 2 = after.
function contextCard(f, stage, changed) {
  if (!f.scopes.length) return [h('div', 'native-title', `${f.name}: built-in function, no execution context of its own`)];
  const global = f.name.startsWith('Global');
  const box = h('div', 'ctx-vars');
  f.scopes.forEach((sc, n) => {
    if (n) box.append(h('div', 'scope', `${sc.label} scope`));
    for (const v of sc.vars) box.append(varLine(v, changed));
  });
  if (!box.childElementCount) box.append(h('div', 'scope', 'no variables'));
  return [
    h('div', 'env-title', global ? 'Global Execution / Global Code Environment' : 'Function Execution Environment'),
    h('div', `ctx-title ${global ? 'gec' : 'fec'}`, global ? 'Global Execution Context (GEC)' : `Function Execution Context (FEC): ${f.name}`),
    h('div', 'stage', stage === 1 ? 'Stage-1 \u2192 Creation phase (memory, hoisting)' : 'Stage-2 \u2192 Execution phase (code runs line by line)'),
    h('div', 'ctx-box', h('div', 'ctx-box-title', stage === 1 ? 'Context initialization: TDZ state' : 'Values now'), box),
  ];
}

function show(i) {
  if (!steps.length) { el.count.textContent = 'Step 0 / 0'; return; }
  at = Math.max(0, Math.min(i, steps.length - 1));
  const s = steps[at], top = s.stack[s.stack.length - 1];
  el.count.textContent = `Step ${at + 1} / ${steps.length}`;
  el.scrub.value = at;
  el.note.textContent = s.note;
  el.note.className = `note ${s.loop === 'micro' ? 'micro' : s.loop === 'task' || s.loop === 'timer' ? 'task' : s.phase}`;
  placeHighlight(s.line, s.phase === 'error');
  [...el['js-out'].children].forEach((li, n) => li.classList.toggle('cur', n + 1 === s.line));
  const cur = el['js-out'].children[s.line - 1];
  if (cur && !el.compiled.hidden) el['js-out'].scrollTop = cur.offsetTop - el['js-out'].clientHeight / 3;

  const before = new Set((steps[at - 1]?.stack || []).map(f => f.key));
  const stageOf = f => (before.has(f.key) ? 2 : 1);
  const changedFor = f => (f === top ? s.changed : []);
  renderList(el.stack, s.stack, f => f.key, f => JSON.stringify([stageOf(f), f.scopes, changedFor(f)]), f => contextCard(f, stageOf(f), changedFor(f)));
  for (const li of el.stack.children) li.classList.toggle('native', !s.stack.find(f => f.key === li.dataset.key)?.scopes.length);

  renderList(el.heap, s.heap, o => o.id, o => JSON.stringify(o), heapCard);
  for (const li of el.heap.children) li.classList.toggle('garbage', !!s.heap.find(o => o.id === li.dataset.key)?.garbage);
  el['gc-banner'].hidden = !s.gc;
  if (s.gc) { el['gc-banner'].textContent = `\u267B ${GC_BANNER[s.gc.phase]} (${s.gc.ids.join(', ')})`; el['gc-banner'].className = `gc-banner ${s.gc.phase}`; }
  const users = id => s.heap.filter(o => o.shape === id && !o.garbage).map(o => o.id);
  const shapes = s.shapes.filter(c => c.parent);
  renderList(el.shapes, shapes, c => c.id, c => `${c.id}${users(c.id)}`, c => [
    h('b', '', c.id), ` = ${c.parent} + ${c.props.at(-1)}  `, h('code', '', `{${c.props.join(', ')}}`),
    users(c.id).length ? h('span', 'used', ` used by ${users(c.id).join(', ')}`) : '',
  ]);

  textList(el.webapis, s.webapis, t => t.key, t => `\u23F1 ${t.label}`);
  textList(el.micro, s.micro, t => t.key, t => t.label);
  textList(el.tasks, s.tasks, t => t.key, t => t.label);
  textList(el.console, s.console.map((text, n) => ({ text, n })), c => `c${c.n}`, c => c.text);

  const mode = ['error', 'done', 'compile', 'boot'].includes(s.phase) ? s.phase : s.loop || (s.phase === 'sync' ? 'sync' : 'idle');
  el['loop-text'].textContent = LOOP_TEXT[mode];
  el.loop.classList.toggle('on', ['micro', 'task', 'timer', 'nextTick', 'timers', 'poll', 'check'].includes(mode));
  el.loop.classList.toggle('micro', mode === 'micro' || mode === 'nextTick');
  showNode(s.node);
  showBoot(s.boot);
  showCpu(s.cpu);

  el.first.disabled = el.prev.disabled = at === 0;
  el.next.disabled = el.last.disabled = at === steps.length - 1;
  for (const b of ['d-resume', 'd-over', 'd-into', 'd-out']) el[b].disabled = at === steps.length - 1;
  el['d-clear'].disabled = !breakpoints.size;
  el['dbg-status'].hidden = !hits(at);
  el['dbg-status'].textContent = `\u23F8 Paused on breakpoint, line ${s.line}`;
}

// Process start: the stages the OS goes through before the first line runs; done ones are ticked.
function showBoot(b) {
  el['boot-os'].textContent = b ? `on ${b.os}` : '';
  el.poller.textContent = b ? b.poller : 'epoll / kqueue / IOCP';
  const labels = b ? b.stages.join('|') : '';
  if (el.boot.dataset.sig !== labels) { el.boot.replaceChildren(...(b ? b.stages.map(label => h('li', '', label)) : [])); el.boot.dataset.sig = labels; }
  [...el.boot.children].forEach((li, i) => { li.classList.toggle('on', b && i === b.at); li.classList.toggle('done', b && i < b.at); });
}

// CPU: the machine stack and the instruction that led to this step.
function showCpu(c) {
  el['cpu-arch'].textContent = c ? `${c.arch}: ${c.regs}` : '';
  el['cpu-name'].textContent = c ? c.arch : '';
  el['cpu-sp'].textContent = c ? c.sp : '';
  el['cpu-frames'].textContent = c ? `${c.frames} frame${c.frames === 1 ? '' : 's'} on the machine stack (it grows down)` : '';
  el['cpu-instr'].textContent = c && c.instr ? c.instr : '';
  el['cpu-instr'].hidden = !(c && c.instr);
  el['cpu-explain'].textContent = c && c.explain ? c.explain : 'no call, return or system call in this step';
}

// Node.js runtime: libuv's phases and queues, its thread pool and the OS kernel.
function showNode(n) {
  el['node-panel'].hidden = !n;
  el['task-h'].hidden = el.tasks.hidden = !!n;
  el['web-title'].textContent = n ? 'libuv timers' : 'Web APIs';
  if (!n) return;
  for (const li of el.phases.children) li.classList.toggle('on', li.dataset.p === n.phase);
  textList(el.ticks, n.ticks, t => t.key, t => t.label);
  textList(el.pollq, n.poll, t => t.key, t => t.label);
  textList(el.immediates, n.immediates, t => t.key, t => t.label);
  textList(el.waiting, n.waiting, t => t.key, t => `waiting: ${t.label}`);
  textList(el.kernel, n.kernel, t => t.key, t => `${t.label} \u00B7 data at ${t.due}ms`);
  renderList(el.threads, n.threads, t => `th${t.id}`, t => `${t.busy}${t.until}`, t => [
    h('b', '', `Thread ${t.id}`), h('span', '', t.busy ? `${t.busy} \u00B7 done at ${t.until}ms` : 'idle'),
  ]);
  for (const li of el.threads.children) li.classList.toggle('busy', !!n.threads.find(t => `th${t.id}` === li.dataset.key)?.busy);
}

// ---- debugger: the whole run is already traced, so each command just finds the next step to show.
// Like DevTools, a breakpoint pauses once each time a frame arrives on its line. A call made on that line
// and the return to it belong to the same visit, so `let r = f()` pauses once, not again after f returns.
function findPausePoints() {
  pausePoints = new Set();
  if (!breakpoints.size) return;
  const lineOf = new Map(); // frame key -> the line that frame is on
  const frames = st => st.filter(f => f.scopes.length); // a native call's line belongs to the function that made it
  steps.forEach((s, j) => {
    const stack = frames(s.stack), prev = frames(steps[j - 1]?.stack || []);
    const keys = new Set(prev.map(f => f.key)), top = stack.at(-1), prevTop = prev.at(-1);
    let owner; // the frame this step's line belongs to
    if (top && !keys.has(top.key)) owner = stack.at(-2); // a call was just pushed: the line is the caller's
    else if (prevTop && !stack.some(f => f.key === prevTop.key)) owner = prevTop; // a frame just returned: its line
    else owner = top;
    if (!owner || s.phase === 'done' || lineOf.get(owner.key) === s.line) return;
    lineOf.set(owner.key, s.line);
    if (breakpoints.has(s.line)) pausePoints.add(j);
  });
}
const hits = j => pausePoints.has(j);
const depth = j => steps[j].stack.filter(f => f.scopes.length).length;
function seek(stopAt) {
  stop();
  let j = at + 1;
  while (j < steps.length - 1 && !stopAt(j)) j++;
  show(j);
}
el['d-resume'].onclick = () => seek(hits);
el['d-into'].onclick = () => { stop(); show(at + 1); };
el['d-over'].onclick = () => { const d = depth(at); seek(j => depth(j) <= d || hits(j)); };
el['d-out'].onclick = () => { const d = depth(at); seek(j => depth(j) < d || hits(j)); };
el['d-clear'].onclick = () => { breakpoints.clear(); findPausePoints(); gutter(); show(at); };

// ---- playback
// At 1x each step stays long enough for a beginner to read its note (about 200 words a minute).
const READ_MS_PER_WORD = 300, MIN_STEP_MS = 2500, MAX_STEP_MS = 8000, FIRST_MOVE_MS = 1000;
const delay = () => {
  const words = (steps[at]?.note || '').split(/\s+/).length;
  return Math.min(Math.max(words * READ_MS_PER_WORD, MIN_STEP_MS), MAX_STEP_MS) / Number(el.speed.value);
};
const showSpeed = () => { el['speed-out'].textContent = `${el.speed.value}\u00D7`; };
el.speed.addEventListener('input', showSpeed);
showSpeed();
function setPlayButton(on) { el.play.textContent = on ? '\u275A\u275A' : '\u25B6'; el.play.setAttribute('aria-label', on ? 'Pause' : 'Play'); }
function stop() { clearTimeout(playing); playing = 0; setPlayButton(false); }
function tick() {
  if (at >= steps.length - 1) return stop();
  show(at + 1);
  if (hits(at)) return stop(); // Play pauses on a breakpoint, like DevTools
  playing = setTimeout(tick, delay());
}
function play() {
  if (playing) return stop();
  if (at >= steps.length - 1) show(0);
  setPlayButton(true);
  // The current note was already on screen before Play, so move soon: a long first wait looks like Play is broken.
  playing = setTimeout(tick, Math.min(delay(), FIRST_MOVE_MS));
}
el.play.onclick = play;
el.first.onclick = () => { stop(); show(0); };
el.prev.onclick = () => { stop(); show(at - 1); };
el.next.onclick = () => { stop(); show(at + 1); };
el.last.onclick = () => { stop(); show(steps.length - 1); };
el.scrub.oninput = () => { stop(); show(+el.scrub.value); };
addEventListener('keydown', e => { // DevTools keys work everywhere, even in the editor
  const dbgKey = { F8: 'd-resume', F10: 'd-over', F11: e.shiftKey ? 'd-out' : 'd-into' }[e.key];
  if (dbgKey) { e.preventDefault(); if (!el[dbgKey].disabled) el[dbgKey].onclick(); return; }
  if (e.target === el.code || e.target.tagName === 'SELECT' || e.target.tagName === 'INPUT') return;
  const act = { ArrowRight: el.next.onclick, ArrowLeft: el.prev.onclick, Home: el.first.onclick, End: el.last.onclick, ' ': play }[e.key];
  if (act) { e.preventDefault(); act(); }
});

// ---- start: a #sample=N link wins, then the last code, then the diagram example
const fromHash = location.hash.match(/sample=(\d+)/);
const linked = fromHash && SAMPLES[+fromHash[1]];
el.code.value = linked ? linked.code : localStorage.getItem(STORE) || SAMPLES[0].code;
el.ts.checked = linked ? !!linked.ts : localStorage.getItem(TS_STORE) === '1';
el.runtime.value = linked ? linked.runtime || 'browser' : localStorage.getItem(RT_STORE) || 'browser';
// first visit: the OS this browser runs on
el.arch.value = localStorage.getItem(ARCH_STORE) || (/Mac/.test(navigator.platform) ? 'arm64' : 'x64'); // most Macs are Apple silicon now
el.os.value = localStorage.getItem(OS_STORE) || (/Win/.test(navigator.platform) ? 'windows' : /Mac/.test(navigator.platform) ? 'mac' : 'linux');
gutter(); syncSampleName(); retrace();
})();
