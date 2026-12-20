/** One variable in a scope, already formatted for display. */
export interface TraceVar {
  name: string;
  /** How it was declared. */
  kind: 'var' | 'let' | 'const' | 'function' | 'param';
  /** True while a let/const is declared but not yet initialised (temporal dead zone). */
  tdz: boolean;
  /** Display text, e.g. `10`, `"hi"`, `[1, 2]`, `ƒ addNum`, or `TDZ`. */
  value: string;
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
  phase: 'sync' | 'micro' | 'task' | 'done' | 'error';
  /** Set when the event loop itself acted in this step. */
  loop: 'idle' | 'micro' | 'timer' | 'task' | null;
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
}

/** Run `source` in the tracer and return every step. Never throws for a problem in `source`. */
export function trace(source: string, options?: TraceOptions): TraceResult;

/** Parse `source` into the tracer's syntax tree. Throws DryRunError on unsupported or invalid code. */
export function parse(source: string): unknown;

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
  DryRunError: typeof DryRunError;
};
export default api;
