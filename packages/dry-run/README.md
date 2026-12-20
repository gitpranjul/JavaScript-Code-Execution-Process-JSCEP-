# jscep-dry-run

Step-by-step JavaScript execution tracer for teaching. Give it a small program; it returns every step with the
call stack, execution contexts and scopes (including the TDZ), console output, Web APIs timers, the microtask
and task queues, and what the event loop did. Zero dependencies, about 40 KB, works in Node and the browser.

The code is **interpreted by the tracer itself**, never handed to `eval` or the page, so it is safe to run
code typed by learners.

Live demo: [JSCEP Dry Run Lab](https://gitpranjul.github.io/JavaScript-Code-Execution-Process-JSCEP-/lab.html)

## Install

```sh
npm install jscep-dry-run
```

## Use

```js
import { trace } from 'jscep-dry-run';            // or: const { trace } = require('jscep-dry-run');

const { steps, error } = trace(`
console.log('A');
setTimeout(() => console.log('B'), 0);
Promise.resolve().then(() => console.log('C'));
console.log('D');
`);

steps.at(-1).console;   // ['A', 'D', 'C', 'B']
error;                  // null
```

In a page without a bundler:

```html
<script src="https://unpkg.com/jscep-dry-run"></script>
<script>
  const { steps } = JSCEPDryRun.trace('let x = 1; x++;');
</script>
```

## API

### `trace(source, { maxSteps = 2000 }) → { steps, error }`

Never throws for a problem in `source`. On a syntax error, an unsupported feature or a runtime error
(TDZ access, assignment to a const, too many steps, too deep recursion) it returns the steps so far and
`error: { message, line }`.

Each step:

| Field | Meaning |
|---|---|
| `line` | 1-based source line the step is about (0 when none) |
| `note` | plain-English explanation, e.g. `addNum #1 returns 15 and is popped.` |
| `phase` | `sync`, `micro`, `task`, `done` or `error` |
| `loop` | `null`, or what the event loop did: `micro`, `timer`, `task`, `idle` |
| `clock` | virtual time in ms (timers advance it; nothing really waits) |
| `changed` | names of variables in the top frame that changed |
| `stack` | frames, bottom (Global) first: `{ key, name, scopes: [{ label, vars: [{ name, kind, tdz, value }] }] }` |
| `console` | every line printed so far |
| `webapis` | pending timers `{ key, label, due }` |
| `micro`, `tasks` | queued callbacks `{ key, label }` |
| `heap` | objects, arrays, functions and promises: `{ id, kind, label, shape, refs, gen, garbage }` |
| `shapes` | hidden classes made so far: `{ id, props, parent }` (C0 {} → C1 {x} → C2 {x, y}) |
| `gc` | `null`, or `{ phase: 'mark' \| 'sweep', ids }` on the two steps of a garbage collection |

Variables that hold an object carry `ref: '#3'`, its heap id.

### Heap, hidden classes and GC

This is a **teaching model of V8**, not its real internals:

- An object gets a heap id the first time it is reachable at a step.
- A plain object's hidden class is its chain of property additions, so `{x, y}` and `{x, y}` share one,
  `{y, x}` gets another, and adding a property moves an object to a new class.
- Garbage is decided at safe points (between outermost statements, and between event-loop jobs). Roots
  are the global scope, the call stack and the queues. Once 3 objects are garbage, a collection runs as a
  mark step and a sweep step; one more runs when the program goes idle. Objects that survive 2
  collections move to the old generation. Real V8 decides by memory size and uses several collectors.

`key` values stay the same while an item lives, so a UI can animate items entering and leaving.
TypeScript types ship in `index.d.ts`.

`parse(source, { ts })` and `tokenize(source)` are exported too, for tools that want the syntax tree.

### Node.js runtime: libuv and the OS

`trace(source, { runtime: 'node' })` runs the code the way Node.js would, as a teaching model:

- `process.nextTick` (runs before promise microtasks), `setImmediate`, `setTimeout` (0 becomes 1ms),
  `require('fs')` with `readFile` / `readFileSync`, and `require('http')` with `get(url, cb)`.
- libuv's loop goes timers → poll → check until nothing is left (the pending and close phases are not
  modelled). An idle poll phase blocks in the OS (epoll / kqueue / IOCP) until the next event.
- File reads run on libuv's thread pool (4 threads, 4ms each; a fifth read waits for a free thread).
  Sockets use no thread: the OS kernel watches them and reports when the response arrives (20ms).
  `readFileSync` blocks the main thread instead.
- Files come from a small pretend disk (`data.txt`, `config.json`, `notes.txt`; anything else is ENOENT),
  and `http.get` calls back with `{ statusCode: 200, body }` instead of a stream.

Each step then carries `node: { phase, ticks, immediates, poll, threads, waiting, kernel }`.

### Operating systems: Linux, macOS, Windows

The same JavaScript runs the same way everywhere; what differs is the OS underneath.
`trace(source, { os: 'linux' | 'mac' | 'windows' })` adds `boot` steps before the program runs, and
the notes name that OS's own calls:

| | Linux | macOS | Windows |
|---|---|---|---|
| start node | `fork()` + `execve()` | `posix_spawn()` | `CreateProcessW()` |
| program file, loader | ELF, ld-linux.so | Mach-O, dyld | PE (.exe), ntdll.dll |
| wait for I/O | epoll (readiness) | kqueue (readiness) | IOCP (completion) |
| file read on a pool thread | `open` / `read` / `close` | `open` / `read` / `close` | `CreateFileW` / `ReadFile` / `CloseHandle` |
| Chrome tab sandbox | seccomp-bpf + namespaces | Seatbelt | restricted token + job object |

Browser runtime: the stages are the tab's renderer process, its sandbox and V8 + Blink starting. With
`ts: true` a `tsc: TS → JS` stage comes before the run. Every step then has
`boot: { os, poller, stages, at }`. A teaching summary: real process start-up has many more steps.

### CPU architectures: x86-64 and ARM64

V8 compiles JavaScript to bytecode that is the same on every CPU; the interpreter, the JIT's output and every
call are machine code for one architecture. `trace(source, { arch: 'x64' | 'arm64', os })` gives each step
`cpu: { arch, sp, pc, regs, frames, instr, explain }`: the instruction that led to it.

| | x86-64 | ARM64 |
|---|---|---|
| call / return | `call` pushes the return address; `ret` pops it | `bl` puts it in x30; `ret` jumps to x30 |
| system call (Linux) | `syscall`, number in rax (write = 1) | `svc #0`, number in x8 (write = 64) |
| system call (macOS) | `syscall`, rax = 0x2000004 for write | `svc #0x80`, x16 = 4 for write |
| Windows | `syscall` inside ntdll.dll (numbers change per build) | `svc` inside ntdll.dll |

In the Node.js runtime `console.log` is a write, `readFileSync` a read and an idle poll phase a wait
(epoll_wait, epoll_pwait on ARM64 Linux, kevent, NtRemoveIoCompletionEx). A sandboxed browser tab makes none.

### TypeScript

TypeScript is JavaScript plus types, and the types are gone before the code runs. `trace(source, { ts: true })`
erases them the way tsc does for erasable syntax, adds a first `compile` step that says so, and runs the
JavaScript that is left. `compileTs(source)` returns that JavaScript (`js`, same line numbers) and the list
of what was removed (`erased`).

Erased: annotations on variables, parameters and return types, `?` optional marks, `interface`, `type`,
`as` / `satisfies`, `!` non-null and definite-assignment marks, generic parameters and type arguments.
Not supported: `enum` (tsc generates a real object for it), `namespace`, classes. **Nothing type-checks the
code**: a type error is not reported, as it would be by tsc.

## What it runs

Supported: `let`/`const`/`var`, hoisting and the TDZ, function declarations and expressions, arrow
functions, closures, recursion, `if`/`else`, `for`, `for…of`, `while`, `break`/`continue`, arrays and
their common methods (`push`, `pop`, `map`, `filter`, `reduce`, `forEach`, …), objects, template
literals, `console.log`, `setTimeout`, `queueMicrotask`, `Promise` (`new`, `resolve`, `reject`, `then`,
`catch`).

Not yet supported (stops with a clear error): `async`/`await`, `class`, `try`/`throw`, `switch`,
destructuring, spread, `this`, modules.

It is a teaching tool, not a spec-complete engine: it models the parts a learner needs to see, with
honest errors for the rest.

## Develop

```sh
npm test            # node:test, no install needed
npm run typecheck   # needs TypeScript
```

## License

MIT
