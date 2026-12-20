/** One variable in a scope, already formatted for display. */
export interface TraceVar {
  name: string;
  /** How it was declared. */
  kind: 'var' | 'let' | 'const' | 'function' | 'param';
  /** True while a let/const is declared but not yet initialised (temporal dead zone). */
  tdz: boolean;
  /** Display text, e.g. `10`, `"hi"`, `[1, 2]`, `ƒ addNum`, or `TDZ`. */
  value: string;
  /** Heap id (`#3`) when the value is an object, array, function or promise. */
  ref?: string;
}

export interface TraceScope {
  /** `Global`, `<name>()` for a function, `Block` or `Loop`. */
  label: string;
  vars: TraceVar[];
}

export interface TraceFrame {
  /** Stable id while this frame is on the stack; use it to animate push and pop. */
  key: string;
  /** `Global (GEC)`, `addNum #2`, or a native call such as `console.log`. */
  name: string;
  /** Outermost first. Empty for native calls. */
  scopes: TraceScope[];
}

export interface TraceQueueItem {
  key: string;
  label: string;
}

export interface TraceTimer extends TraceQueueItem {
  /** Virtual time (ms) at which the timer fires. */
  due: number;
}

export interface TraceStep {
  /** 1-based source line this step is about; 0 when no single line applies. */
  line: number;
  /** Plain-English explanation of what just happened. */
  note: string;
  /** `boot` steps come first when an `os` is chosen: the OS starting the process. `compile` is tsc erasing the types. */
  phase: 'boot' | 'compile' | 'sync' | 'micro' | 'task' | 'done' | 'error';
  /** Set when the event loop itself acted in this step. */
  /** What the event loop did in this step. `timers`, `poll`, `check` and `nextTick` only happen in the Node.js runtime. */
  loop: 'idle' | 'micro' | 'timer' | 'task' | 'nextTick' | 'timers' | 'poll' | 'check' | null;
  /** Virtual clock in ms. */
  clock: number;
  /** Variables of the top frame that changed in this step. */
  changed: string[];
  /** Bottom (Global) first, top last. */
  stack: TraceFrame[];
  /** Every line printed so far. */
  console: string[];
  webapis: TraceTimer[];
  micro: TraceQueueItem[];
  tasks: TraceQueueItem[];
  /** Live and garbage objects, in the order they were first reached. */
  heap: HeapObject[];
  /** Every hidden class made so far (a transition tree rooted at C0). */
  shapes: HiddenClass[];
  /** Set on the two steps of a garbage collection. */
  gc: TraceGc | null;
  /** Node.js runtime only (null in the browser runtime): libuv's queues, thread pool and the OS kernel. */
  node: NodeState | null;
  /** Set on every step when an `os` is chosen: the process-start stages and which one this step is in. */
  boot: BootState | null;
  /** Set when an `arch` is chosen: what the CPU did to reach this step. */
  cpu: CpuState | null;
}

export interface CpuState {
  /** 'x86-64' or 'ARM64 (AArch64)'. */
  arch: string;
  /** Stack-pointer and program-counter register names. */
  sp: string;
  pc: string;
  regs: string;
  /** Frames on the machine stack (the call stack's depth). */
  frames: number;
  /** The instruction that led here (call/bl, ret, syscall/svc), or null. */
  instr: string | null;
  explain: string | null;
}

export interface BootState {
  /** 'Linux', 'macOS' or 'Windows'. */
  os: string;
  /** How this OS waits for I/O: epoll, kqueue or IOCP. */
  poller: string;
  /** Stage labels in order; the last one is the program running. */
  stages: string[];
  /** Index into `stages` of the stage this step is in. */
  at: number;
}

export interface NodeState {
  /** The libuv phase the loop is in; null before the loop starts and after it ends. */
  phase: 'timers' | 'poll' | 'check' | null;
  ticks: TraceQueueItem[];
  /** setImmediate callbacks waiting for the check phase. */
  immediates: TraceQueueItem[];
  /** Finished I/O whose callbacks wait for the poll phase. */
  poll: TraceQueueItem[];
  /** libuv's thread pool (4 threads). `until` is the virtual time the job finishes. */
  threads: { id: number; busy: string | null; until: number | null }[];
  /** File jobs waiting for a free thread. */
  waiting: TraceQueueItem[];
  /** Sockets the OS kernel watches (epoll / kqueue / IOCP); `due` is when the response arrives. */
  kernel: (TraceQueueItem & { due: number })[];
}

/** An object in the heap model. Plain objects carry their hidden class. */
export interface HeapObject {
  id: string;
  kind: 'object' | 'array' | 'function' | 'promise';
  /** e.g. `{x: 1, y: 2}`, `ƒ increment (closure keeps count = 2)`. */
  label: string;
  /** Hidden class id such as `C2`, for plain objects; null otherwise. */
  shape: string | null;
  /** Heap ids this object points to (for a function: what its closure keeps). */
  refs: string[];
  /** Survived two collections = old generation. */
  gen: 'young' | 'old';
  /** Unreachable at the last safe point; the next collection frees it. */
  garbage: boolean;
}

/** A hidden class: the properties added so far, and the class it came from. */
export interface HiddenClass {
  id: string;
  props: string[];
  parent: string | null;
}

export interface TraceGc {
  phase: 'mark' | 'sweep';
  /** The garbage objects this collection frees. */
  ids: string[];
}

export interface TraceError {
  message: string;
  line: number;
}

export interface TraceResult {
  steps: TraceStep[];
  /** Null when the program ran to the end. The steps before the error are kept. */
  error: TraceError | null;
}

export interface TraceOptions {
  /** Stop with an error after this many steps (default 2000), so endless loops end. */
  maxSteps?: number;
  /** Read `source` as TypeScript: types are erased (as tsc does), then the JavaScript runs. Nothing type-checks it. */
  ts?: boolean;
  /** `node` adds process.nextTick, setImmediate, require('fs') and require('http') and runs libuv's event loop. Default `browser`. */
  runtime?: 'browser' | 'node';
  /** Show how this OS starts the process (boot steps) and name its own system calls and I/O mechanism. Default: none. */
  os?: 'linux' | 'mac' | 'windows' | null;
  /** Show the CPU's side: calls, returns and system-call instructions for this architecture. Default: none. */
  arch?: 'x64' | 'arm64' | null;
}

/** One piece of TypeScript that compiling removed. */
export interface ErasedType {
  line: number;
  kind: 'type annotation' | 'parameter type' | 'return type' | 'interface' | 'type alias' | 'as assertion' | 'satisfies assertion'
    | 'optional mark' | 'non-null assertion' | 'definite assignment mark' | 'generic parameters' | 'type arguments';
  text: string;
}

/** Compile TypeScript to JavaScript by erasing types. Line N of `js` is line N of `source`. Throws DryRunError on code it cannot read. */
export function compileTs(source: string): { js: string; erased: ErasedType[] };

/** Run `source` in the tracer and return every step. Never throws for a problem in `source`. */
export function trace(source: string, options?: TraceOptions): TraceResult;

/** Parse `source` into the tracer's syntax tree. Throws DryRunError on unsupported or invalid code. */
export function parse(source: string, options?: { ts?: boolean }): unknown;

export interface Token {
  t: 'num' | 'str' | 'tpl' | 'id' | 'kw' | 'p' | 'eof';
  v?: unknown;
  line: number;
}

export function tokenize(source: string, firstLine?: number): Token[];

export class DryRunError extends Error {
  line: number;
  constructor(message: string, line?: number);
}

declare const api: {
  trace: typeof trace;
  parse: typeof parse;
  tokenize: typeof tokenize;
  compileTs: typeof compileTs;
  DryRunError: typeof DryRunError;
};
export default api;
