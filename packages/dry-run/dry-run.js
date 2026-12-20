/* jscep-dry-run: step-by-step JavaScript execution tracer (MIT).
   Runs a small subset of JavaScript in a sandbox of its own (the user's code is never handed to the browser to run)
   and records a snapshot after every step: call stack, scopes, console, Web APIs, microtask and task queues.
   Supported: let/const/var, hoisting and TDZ, functions, arrows, closures, if/for/for-of/while, arrays, objects,
   template strings, console.log, setTimeout, queueMicrotask, Promise (new, resolve, reject, then, catch).
   Not supported (clear error instead): async/await, classes, try/throw, switch, destructuring, spread. */
(function (root) {
'use strict';

class DryRunError extends Error {
  constructor(message, line) { super(message); this.line = line || 0; }
}

// ---------------------------------------------------------------- tokenizer
const PUNCT = ['===', '!==', '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '++', '--', '+=', '-=', '*=', '/=', '%=',
  '(', ')', '{', '}', '[', ']', ';', ',', '.', '?', ':', '+', '-', '*', '/', '%', '<', '>', '!', '=', '|', '&']; // | and & only for TS types
const KEYWORDS = new Set(['let', 'const', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'break', 'continue',
  'true', 'false', 'null', 'undefined', 'typeof', 'new']);
const UNSUPPORTED = new Set(['async', 'await', 'class', 'try', 'catch', 'throw', 'switch', 'do', 'yield', 'import', 'export',
  'this', 'delete', 'in', 'instanceof', 'debugger', 'with']);
const ESCAPES = { n: '\n', t: '\t', r: '\r', '0': '\0' };

function tokenize(src, firstLine = 1) {
  const out = [];
  let i = 0, line = firstLine;
  const push = (tok, start) => {
    tok.nl = out.length > 0 && out[out.length - 1].endLine < tok.line;
    tok.pos = start; tok.end = i; tok.endLine = line;
    out.push(tok);
  };
  const readEscape = j => [ESCAPES[src[j + 1]] ?? src[j + 1], j + 2];
  while (i < src.length) {
    const c = src[i], start = i, startLine = line;
    if (c === '\n') { line++; i++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') {
      const e = src.indexOf('*/', i + 2);
      if (e < 0) throw new DryRunError('This comment is never closed with */', line);
      for (; i < e + 2; i++) if (src[i] === '\n') line++;
      continue;
    }
    if (/\d/.test(c) || (c === '.' && /\d/.test(src[i + 1]))) {
      const m = /^\d*\.?\d+(?:e[+-]?\d+)?/i.exec(src.slice(i));
      i += m[0].length; push({ t: 'num', v: Number(m[0]), line: startLine }, start); continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1, s = '';
      while (j < src.length && src[j] !== c) {
        if (src[j] === '\n') throw new DryRunError('This string is never closed', startLine);
        if (src[j] === '\\') { let ch; [ch, j] = readEscape(j); s += ch; continue; }
        s += src[j++];
      }
      if (j >= src.length) throw new DryRunError('This string is never closed', startLine);
      i = j + 1; push({ t: 'str', v: s, line: startLine }, start); continue;
    }
    if (c === '`') {
      const quasis = [], exprs = [];
      let j = i + 1, s = '';
      while (j < src.length && src[j] !== '`') {
        if (src[j] === '\\') { let ch; [ch, j] = readEscape(j); s += ch; continue; }
        if (src[j] === '$' && src[j + 1] === '{') {
          let depth = 1, k = j + 2;
          while (k < src.length && depth) { if (src[k] === '{') depth++; else if (src[k] === '}') depth--; k++; }
          if (depth) throw new DryRunError('A ${ in this template string is never closed', line);
          quasis.push(s); s = '';
          exprs.push({ src: src.slice(j + 2, k - 1), line });
          for (let x = j; x < k; x++) if (src[x] === '\n') line++;
          j = k; continue;
        }
        if (src[j] === '\n') line++;
        s += src[j++];
      }
      if (j >= src.length) throw new DryRunError('This template string is never closed', startLine);
      quasis.push(s);
      i = j + 1; push({ t: 'tpl', quasis, exprs, line: startLine }, start); continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i; while (j < src.length && /[\w$]/.test(src[j])) j++;
      const w = src.slice(i, j); i = j;
      push({ t: KEYWORDS.has(w) ? 'kw' : 'id', v: w, line: startLine }, start); continue;
    }
    const p = PUNCT.find(x => src.startsWith(x, i));
    if (!p) throw new DryRunError(`Unexpected character "${c}"`, line);
    i += p.length; push({ t: 'p', v: p, line: startLine }, start);
  }
  push({ t: 'eof', v: '', line }, i);
  return out;
}

// ---------------------------------------------------------------- parser
const PREC = { '??': 1, '||': 2, '&&': 3, '===': 4, '!==': 4, '==': 4, '!=': 4, '<': 5, '>': 5, '<=': 5, '>=': 5,
  '+': 6, '-': 6, '*': 7, '/': 7, '%': 7 };
const ASSIGN_OPS = new Set(['=', '+=', '-=', '*=', '/=', '%=']);

class Parser {
  constructor(src, firstLine = 1, ts = false) { this.src = src; this.toks = tokenize(src, firstLine); this.i = 0; this.ts = ts; this.erased = []; }
  get tok() { return this.toks[this.i]; }
  peek(n = 1) { return this.toks[Math.min(this.i + n, this.toks.length - 1)]; }
  is(v) { const k = this.tok; return k.v === v && (k.t === 'p' || k.t === 'kw'); }
  eat(v) { if (this.is(v)) { this.i++; return true; } return false; }
  expect(v) { if (!this.eat(v)) this.fail(`Expected "${v}"`); }
  fail(msg) {
    const k = this.tok;
    throw new DryRunError(k.t === 'eof' ? `${msg}, but the code ended` : `${msg}, but found ${k.t === 'str' ? 'a string' : `"${k.v}"`}`, k.line);
  }
  text(from) { return this.src.slice(this.toks[from].pos, this.toks[this.i - 1].end); }
  semi() {
    if (this.eat(';') || this.is('}') || this.tok.t === 'eof' || this.tok.nl) return;
    this.fail('Expected ";"');
  }
  ident() {
    const k = this.tok;
    if (k.t === 'id' && UNSUPPORTED.has(k.v)) throw new DryRunError(`"${k.v}" is not supported in the dry run yet`, k.line);
    if (k.t !== 'id') this.fail('Expected a name');
    this.i++; return k.v;
  }

  // ---- TypeScript: types are parsed only so they can be erased, as tsc does; nothing checks them.
  erase(from, kind) {
    const a = this.toks[from], z = this.toks[this.i - 1];
    this.erased.push({ start: a.pos, end: z.end, line: a.line, kind, text: this.src.slice(a.pos, z.end) });
  }
  skipBalanced(open, close) {
    let depth = 0;
    do {
      if (this.tok.t === 'eof') this.fail(`Expected "${close}"`);
      if (this.is(open)) depth++; else if (this.is(close)) depth--;
      this.i++;
    } while (depth > 0);
  }
  type() { // A | B & C, each a name, literal, object, tuple or function type, maybe with <args> and []
    if (!this.eat('|')) this.eat('&');
    do {
      const k = this.tok;
      if (this.is('(')) { this.skipBalanced('(', ')'); if (this.eat('=>')) this.type(); }
      else if (this.is('{')) this.skipBalanced('{', '}');
      else if (this.is('[')) this.skipBalanced('[', ']');
      else if (['id', 'kw', 'str', 'num'].includes(k.t)) {
        this.i++;
        if (k.v === 'typeof' || k.v === 'keyof') this.i++;
        while (this.eat('.')) this.i++;
        if (this.is('<')) this.skipBalanced('<', '>');
      } else this.fail('Expected a type');
      while (this.is('[') && this.peek().t === 'p' && this.peek().v === ']') this.i += 2;
    } while (this.eat('|') || this.eat('&'));
  }
  optType(kind) {
    if (!this.ts || !this.is(':')) return;
    const s = this.i; this.i++; this.type(); this.erase(s, kind);
  }
  genericCall() { // `<T>(` after a callee is a type argument list; otherwise `<` is less-than
    const s = this.i;
    try { this.skipBalanced('<', '>'); } catch { this.i = s; return false; }
    if (!this.is('(')) { this.i = s; return false; }
    this.erase(s, 'type arguments');
    return true;
  }
  optGenerics() {
    if (!this.ts || !this.is('<')) return;
    const s = this.i; this.skipBalanced('<', '>'); this.erase(s, 'generic parameters');
  }
  tsDeclaration() { // interface / type alias: erased whole. enum is not erasable: tsc emits code for it.
    const k = this.tok, line = k.line, s = this.i;
    if (k.v === 'enum') throw new DryRunError('enum is not just a type: tsc turns it into a real JavaScript object, which the dry run does not do yet', line);
    this.i += 2;
    if (this.is('<')) this.skipBalanced('<', '>');
    if (k.v === 'interface') { while (!this.is('{')) { if (this.tok.t === 'eof') this.fail('Expected "{"'); this.i++; } this.skipBalanced('{', '}'); }
    else { this.expect('='); this.type(); this.eat(';'); }
    this.erase(s, k.v === 'interface' ? 'interface' : 'type alias');
    return { type: 'Empty', line };
  }

  program() {
    const body = [];
    while (this.tok.t !== 'eof') body.push(this.statement());
    return { type: 'Program', body, line: 1 };
  }

  statement() {
    const k = this.tok, line = k.line;
    if (k.t === 'id' && UNSUPPORTED.has(k.v)) throw new DryRunError(`"${k.v}" is not supported in the dry run yet`, line);
    if (this.ts && k.t === 'id' && ['interface', 'type', 'enum'].includes(k.v) && this.peek().t === 'id' && !this.peek().nl) return this.tsDeclaration();
    if (this.is('{')) return this.block();
    if (this.eat(';')) return { type: 'Empty', line };
    if (k.t === 'kw') {
      switch (k.v) {
        case 'let': case 'const': case 'var': { const d = this.varDecl(); this.semi(); return d; }
        case 'function': return this.func(true);
        case 'return': {
          this.i++;
          const arg = this.is(';') || this.is('}') || this.tok.nl || this.tok.t === 'eof' ? null : this.expr();
          this.semi(); return { type: 'Return', arg, line };
        }
        case 'if': {
          this.i++; this.expect('('); const test = this.expr(); this.expect(')');
          const then = this.statement(); const alt = this.eat('else') ? this.statement() : null;
          return { type: 'If', test, then, alt, line };
        }
        case 'while': {
          this.i++; this.expect('('); const test = this.expr(); this.expect(')');
          return { type: 'While', test, body: this.statement(), line };
        }
        case 'for': return this.forStmt();
        case 'break': case 'continue': this.i++; this.semi(); return { type: k.v === 'break' ? 'Break' : 'Continue', line };
      }
    }
    const expr = this.expr(); this.semi();
    return { type: 'Expr', expr, line };
  }

  block() {
    const line = this.tok.line; this.expect('{');
    const body = [];
    while (!this.is('}')) { if (this.tok.t === 'eof') this.fail('Expected "}"'); body.push(this.statement()); }
    const endLine = this.tok.line; this.i++;
    return { type: 'Block', body, line, endLine };
  }

  varDecl() {
    const kind = this.tok.v, line = this.tok.line; this.i++;
    const decls = [];
    do {
      const name = this.ident();
      if (this.ts && this.is('!')) { const s = this.i; this.i++; this.erase(s, 'definite assignment mark'); }
      this.optType('type annotation');
      const init = this.eat('=') ? this.expr() : null;
      if (!init && kind === 'const') throw new DryRunError(`const ${name} needs a value`, line);
      decls.push({ name, init });
    } while (this.eat(','));
    return { type: 'Var', kind, decls, line };
  }

  forStmt() {
    const line = this.tok.line; this.i++; this.expect('(');
    const declStart = this.is('let') || this.is('const') || this.is('var');
    if (declStart && this.peek(2).t === 'id' && this.peek(2).v === 'of') {
      const kind = this.tok.v; this.i++;
      const name = this.ident(); this.i++;
      const iter = this.expr(); this.expect(')');
      return { type: 'ForOf', kind, name, iter, body: this.statement(), line };
    }
    let init = null;
    if (!this.is(';')) init = declStart ? this.varDecl() : { type: 'Expr', expr: this.expr(), line };
    this.expect(';');
    const test = this.is(';') ? null : this.expr(); this.expect(';');
    const update = this.is(')') ? null : this.expr(); this.expect(')');
    return { type: 'For', init, test, update, body: this.statement(), line };
  }

  func(isDecl) {
    const line = this.tok.line; this.i++;
    let name = null;
    if (this.tok.t === 'id') name = this.ident();
    else if (isDecl) this.fail('Expected a function name');
    this.optGenerics();
    const params = this.params();
    this.optType('return type');
    const body = this.block();
    return { type: isDecl ? 'FuncDecl' : 'FuncExpr', name, params, body, line };
  }

  params() {
    this.expect('(');
    const ps = [];
    if (!this.is(')')) do {
      ps.push(this.ident());
      if (this.ts && this.is('?')) { const s = this.i; this.i++; this.erase(s, 'optional mark'); }
      this.optType('parameter type');
    } while (this.eat(','));
    this.expect(')');
    return ps;
  }

  expr() { const s = this.i; const e = this.assign(); e.src = this.text(s); return e; }

  assign() {
    if (this.isArrow()) return this.arrow();
    const left = this.ternary();
    if (this.tok.t === 'p' && ASSIGN_OPS.has(this.tok.v)) {
      const op = this.tok.v; this.i++;
      if (left.type !== 'Id' && left.type !== 'Member') throw new DryRunError('You can only assign to a variable or a property', left.line);
      return { type: 'Assign', op, left, right: this.expr(), line: left.line };
    }
    return left;
  }

  isArrow() {
    if (this.tok.t === 'id' && this.peek().t === 'p' && this.peek().v === '=>') return true;
    if (!this.is('(')) return false;
    let depth = 0, j = this.i;
    for (; j < this.toks.length; j++) {
      const k = this.toks[j];
      if (k.t !== 'p') continue;
      if (k.v === '(') depth++;
      else if (k.v === ')' && --depth === 0) break;
    }
    const next = this.toks[j + 1];
    if (next && next.t === 'p' && next.v === ':' && this.ts) { // (a: T): R => ... : try reading a return type
      const save = this.i;
      try { this.i = j + 2; this.type(); return this.is('=>'); } catch { return false; } finally { this.i = save; }
    }
    return !!next && next.t === 'p' && next.v === '=>';
  }

  arrow() {
    const line = this.tok.line;
    const params = this.tok.t === 'id' ? [this.ident()] : this.params();
    this.optType('return type');
    this.expect('=>');
    if (this.is('{')) return { type: 'FuncExpr', arrow: true, name: null, params, body: this.block(), line };
    const e = this.expr();
    return { type: 'FuncExpr', arrow: true, name: null, params, line,
      body: { type: 'Block', body: [{ type: 'Return', arg: e, line: e.line }], line, endLine: e.line } };
  }

  ternary() {
    const test = this.binary(1);
    if (!this.eat('?')) return test;
    const a = this.expr(); this.expect(':'); const b = this.expr();
    return { type: 'Cond', test, a, b, line: test.line };
  }

  binary(min) {
    let left = this.unary();
    for (;;) {
      const k = this.tok, p = k.t === 'p' ? PREC[k.v] : undefined;
      if (!p || p < min) return left;
      this.i++;
      const right = this.binary(p + 1);
      left = { type: ['&&', '||', '??'].includes(k.v) ? 'Logical' : 'Binary', op: k.v, left, right, line: left.line };
    }
  }

  unary() {
    const k = this.tok;
    if ((k.t === 'p' && ['!', '-', '+'].includes(k.v)) || (k.t === 'kw' && k.v === 'typeof')) {
      this.i++; return { type: 'Unary', op: k.v, arg: this.unary(), line: k.line };
    }
    if (k.t === 'p' && (k.v === '++' || k.v === '--')) {
      this.i++; const arg = this.unary(); this.target(arg);
      return { type: 'Update', op: k.v, prefix: true, arg, line: k.line };
    }
    const e = this.call(), n = this.tok;
    if (n.t === 'p' && (n.v === '++' || n.v === '--') && !n.nl) {
      this.i++; this.target(e);
      return { type: 'Update', op: n.v, prefix: false, arg: e, line: e.line };
    }
    return e;
  }

  target(e) { if (e.type !== 'Id' && e.type !== 'Member') throw new DryRunError('++ and -- need a variable or a property', e.line); }

  call() {
    const start = this.i;
    let e;
    if (this.is('new')) {
      const line = this.tok.line; this.i++;
      e = { type: 'New', callee: this.primary(), args: this.args(), line };
    } else e = this.primary();
    for (;;) {
      if (this.eat('.')) {
        const k = this.tok;
        if (k.t !== 'id' && k.t !== 'kw') this.fail('Expected a property name');
        this.i++;
        e = { type: 'Member', obj: e, prop: { type: 'Lit', value: k.v }, computed: false, line: e.line };
      } else if (this.is('[')) {
        this.i++; const prop = this.expr(); this.expect(']');
        e = { type: 'Member', obj: e, prop, computed: true, line: e.line };
      } else if (this.is('(')) {
        e = { type: 'Call', callee: e, args: this.args(), line: e.line };
        e.src = this.text(start);
      } else if (this.ts && this.tok.t === 'id' && (this.tok.v === 'as' || this.tok.v === 'satisfies') && !this.tok.nl) {
        const s = this.i; this.i++; this.type(); this.erase(s, `${this.toks[s].v} assertion`);
      } else if (this.ts && this.is('<') && this.genericCall()) {
        // f<T>(x): the type arguments were erased; the call itself is read next turn
      } else if (this.ts && this.is('!') && !this.tok.nl) {
        const s = this.i; this.i++; this.erase(s, 'non-null assertion');
      } else return e;
    }
  }

  args() {
    this.expect('(');
    const list = [];
    while (!this.is(')')) { list.push(this.expr()); if (!this.eat(',')) break; }
    this.expect(')');
    return list;
  }

  primary() {
    const k = this.tok, line = k.line;
    switch (k.t) {
      case 'num': case 'str': this.i++; return { type: 'Lit', value: k.v, line };
      case 'tpl': {
        this.i++;
        const exprs = k.exprs.map(x => {
          const p = new Parser(x.src, x.line), e = p.expr();
          if (p.tok.t !== 'eof') p.fail('Unexpected text inside ${ }');
          return e;
        });
        return { type: 'Tpl', quasis: k.quasis, exprs, line };
      }
      case 'id': return { type: 'Id', name: this.ident(), line };
      case 'kw':
        if (k.v === 'true' || k.v === 'false') { this.i++; return { type: 'Lit', value: k.v === 'true', line }; }
        if (k.v === 'null') { this.i++; return { type: 'Lit', value: null, line }; }
        if (k.v === 'undefined') { this.i++; return { type: 'Lit', value: undefined, line }; }
        if (k.v === 'function') return this.func(false);
        break;
      case 'p':
        if (k.v === '(') { this.i++; const e = this.expr(); this.expect(')'); return e; }
        if (k.v === '[') {
          this.i++; const items = [];
          while (!this.is(']')) { items.push(this.expr()); if (!this.eat(',')) break; }
          this.expect(']'); return { type: 'Arr', items, line };
        }
        if (k.v === '{') {
          this.i++; const props = [];
          while (!this.is('}')) {
            const kk = this.tok;
            if (!['id', 'str', 'num', 'kw'].includes(kk.t)) this.fail('Expected a property name');
            this.i++;
            const key = String(kk.v);
            let value;
            if (this.eat(':')) value = this.expr();
            else if (kk.t === 'id') value = { type: 'Id', name: key, line: kk.line };
            else this.fail('Expected ":"');
            props.push({ key, value });
            if (!this.eat(',')) break;
          }
          this.expect('}'); return { type: 'Obj', props, line };
        }
    }
    this.fail('Unexpected token');
  }
}

const parse = (src, { ts = false } = {}) => new Parser(src, 1, ts).program();

/** TypeScript to JavaScript the way tsc does it for erasable syntax: types are removed, nothing else changes.
    Removed text keeps its line breaks, so line N of the JavaScript is line N of the TypeScript. */
function compileTs(source) {
  const p = new Parser(source, 1, true);
  p.program();
  let js = '', at = 0;
  for (const e of p.erased.sort((a, b) => a.start - b.start)) {
    let start = e.start;
    while (start > at && (source[start - 1] === ' ' || source[start - 1] === '\t')) start--; // `x as T` -> `x`, not `x `
    js += source.slice(at, start) + source.slice(start, e.end).replace(/[^\n]/g, '');
    at = e.end;
  }
  js += source.slice(at);
  return { js, erased: p.erased.map(({ line, kind, text }) => ({ line, kind, text })) };
}

// ---------------------------------------------------------------- runtime values
const TDZ = Symbol('TDZ');
class Fn { constructor(node, env, name) { this.node = node; this.env = env; this.name = name; } }
class Builtin { constructor(name, impl) { this.name = name; this.impl = impl; } }
class Prom { constructor() { this.state = 'pending'; this.value = undefined; this.reactions = []; } }
class Env { constructor(parent, label) { this.parent = parent; this.label = label; this.vars = new Map(); } }
const isObj = v => v !== null && typeof v === 'object';
const isFn = v => v instanceof Fn || v instanceof Builtin;
const fnLabel = f => (isFn(f) ? f.name : 'callback');
const isPlain = v => isObj(v) && !Array.isArray(v) && Object.getPrototypeOf(v) === null;
// What the Heap view shows: objects, arrays, functions and promises (scopes and natives are traversed, not shown).
const isHeap = v => Array.isArray(v) || v instanceof Fn || v instanceof Prom || isPlain(v);
const heapKind = v => (Array.isArray(v) ? 'array' : v instanceof Fn ? 'function' : v instanceof Prom ? 'promise' : 'object');

// Teaching model of V8's garbage collector, not its real heuristics: a collection runs at a safe point
// once this many objects are garbage, and an object that survives this many collections moves to the old generation.
const GC_GARBAGE_LIMIT = 3, SURVIVALS_TO_OLD = 2;

// Node.js teaching model: libuv's thread pool has 4 threads by default (UV_THREADPOOL_SIZE); a file read takes
// FILE_MS and a network round trip NET_MS of virtual time. DISK is the pretend file system fs reads from.
const NODE_THREADS = 4, FILE_MS = 4, NET_MS = 20;
const DISK = { 'data.txt': 'Hello from the disk', 'config.json': '{"port": 3000}', 'notes.txt': 'libuv reads files on a thread' };
// What each operating system does under the same JavaScript: how it starts the process, loads the program,
// waits for I/O and sandboxes a browser tab. A teaching summary, not every detail.
// `generic` is used when no OS is chosen: the notes then name all three.
const OSES = {
  generic: { poller: 'epoll on Linux, kqueue on macOS, IOCP on Windows', wait: 'epoll_wait / kqueue / GetQueuedCompletionStatus', file: 'open, read and close system calls' },
  linux: {
    name: 'Linux', exe: 'node', binary: 'ELF', loader: 'the dynamic loader ld-linux.so', libs: 'libc.so, libstdc++.so',
    spawn: 'fork() + execve()', poller: 'epoll', wait: 'epoll_wait()', completion: false, file: 'open(), read() and close() system calls',
    threads: 'pthreads', exit: 'exit_group()', sandbox: 'seccomp-bpf system-call filters and Linux namespaces',
    tab: 'fork() from Chrome\'s zygote process',
  },
  mac: {
    name: 'macOS', exe: 'node', binary: 'Mach-O', loader: 'dyld', libs: 'libSystem.dylib',
    spawn: 'posix_spawn()', poller: 'kqueue', wait: 'kevent()', completion: false, file: 'open(), read() and close() system calls',
    threads: 'pthreads', exit: 'exit()', sandbox: 'a Seatbelt sandbox profile', tab: 'posix_spawn()',
  },
  windows: {
    name: 'Windows', exe: 'node.exe', binary: 'PE (.exe)', loader: 'the Windows loader in ntdll.dll', libs: 'kernel32.dll, ws2_32.dll',
    spawn: 'CreateProcessW()', poller: 'IOCP (I/O completion ports)', wait: 'GetQueuedCompletionStatusEx()', completion: true,
    file: 'CreateFileW(), ReadFile() and CloseHandle() calls', threads: 'Windows threads', exit: 'ExitProcess()',
    sandbox: 'a restricted token, a job object and low integrity level', tab: 'CreateProcessW()',
  },
};

// The CPU under the same JavaScript. V8 turns JS into bytecode that is the same on every CPU; its interpreter,
// its JIT output and every call and system call are machine code for one architecture.
const ARCHES = {
  x64: {
    name: 'x86-64', sp: 'rsp', pc: 'rip', regs: '16 general 64-bit registers (rax … r15)',
    call: 'call', callNote: 'call pushes the return address onto the stack (rsp goes down 8 bytes) and jumps to the function',
    retNote: 'ret pops the return address off the stack into rip and jumps back',
  },
  arm64: {
    name: 'ARM64 (AArch64)', sp: 'sp', pc: 'pc', regs: '31 general 64-bit registers (x0 … x30)',
    call: 'bl', callNote: 'bl puts the return address in the link register x30 and jumps; the new frame then saves x29 and x30 on the stack',
    retNote: 'ret jumps back to the address in x30',
  },
};
// System calls: the instruction, the register that holds the call number, and the numbers this model uses.
// Windows numbers change with every build, so programs go through ntdll.dll and only its function names are shown.
const SYSCALLS = {
  linux: {
    x64: { instr: 'syscall', reg: 'rax', write: ['write', 1], read: ['read', 0], wait: ['epoll_wait', 232] },
    arm64: { instr: 'svc #0', reg: 'x8', write: ['write', 64], read: ['read', 63], wait: ['epoll_pwait', 22] },
  },
  mac: {
    x64: { instr: 'syscall', reg: 'rax', write: ['write', '0x2000004'], read: ['read', '0x2000003'], wait: ['kevent', '0x200016b'] },
    arm64: { instr: 'svc #0x80', reg: 'x16', write: ['write', 4], read: ['read', 3], wait: ['kevent', 363] },
  },
  windows: {
    x64: { instr: 'syscall', reg: 'rax', write: ['NtWriteFile (stdout as a pipe or file)'], read: ['NtReadFile'], wait: ['NtRemoveIoCompletionEx'] },
    arm64: { instr: 'svc', reg: null, write: ['NtWriteFile (stdout as a pipe or file)'], read: ['NtReadFile'], wait: ['NtRemoveIoCompletionEx'] },
  },
};

// The process-start stages shown before the program runs: [label, note] pairs.
function bootStages(o, node, ts, cpu) {
  const file = `app.${ts ? 'ts' : 'js'}`;
  const tsStage = ts ? [['tsc: TS \u2192 JS', null]] : []; // its note is the compile step's own
  return node ? [
    [`Shell \u2192 ${o.spawn}`, `You type "node ${file}". The shell asks the ${o.name} kernel to start a new process with ${o.spawn}: it gets its own process id and its own virtual memory.`],
    [`Load ${o.binary}`, `The kernel maps the ${o.exe} program file (${o.binary} format${cpu ? `, ${cpu.name} machine code` : ''}) into that memory, and ${o.loader} links the shared libraries it needs (${o.libs}).`],
    ['Start V8 + libuv', `node's main() starts V8 (its heap and isolate) on the main thread and libuv's event loop, which will wait for I/O with ${o.poller}. libuv makes its 4 thread-pool threads (${o.threads}) only when the first job needs them.`],
    ...tsStage,
    [`Run ${file}`, null],
  ] : [
    [`Tab \u2192 ${o.tab}`, `Chrome's browser process starts a renderer process for this tab with ${o.tab}. Each tab's JavaScript runs in its own OS process.`],
    ['Sandbox', `${o.name} locks the renderer in a sandbox: ${o.sandbox}. It cannot open files or sockets itself; it asks the browser process over IPC.`],
    ['Start V8 + Blink', 'V8 (its heap and isolate) and Blink start on the renderer\'s main thread, and its event loop waits for tasks. Timers and the network run outside JavaScript: in the browser process and its network service.'],
    ...tsStage,
    ['Run the script', null],
  ];
}

const nsObj = obj => Object.assign(Object.create(null), obj);
const qItem = x => ({ key: x.key, label: x.label });

// Hoisting: the var names a body declares, without looking inside nested functions.
function varNames(stmts, out = []) {
  for (const s of stmts) {
    if (!s) continue;
    if (s.type === 'Var' && s.kind === 'var') out.push(...s.decls.map(d => d.name));
    else if (s.type === 'ForOf' && s.kind === 'var') out.push(s.name);
    else if (s.type === 'Block') varNames(s.body, out);
    else if (s.type === 'If') varNames([s.then, s.alt], out);
    else if (s.type === 'While' || s.type === 'ForOf') varNames([s.body], out);
    else if (s.type === 'For') varNames([s.init, s.body], out);
  }
  return out;
}

// ---------------------------------------------------------------- the machine
class Machine {
  constructor(maxSteps, runtime = 'browser', os = null, arch = null) {
    this.node = runtime === 'node';
    this.os = OSES[os] || OSES.generic;
    this.arch = ARCHES[arch] || null; this.sys = os && arch ? SYSCALLS[os][arch] : null;
    this.depth = 0; this.pendingSys = null;
    this.max = maxSteps; this.steps = []; this.out = []; this.stack = [];
    this.timers = []; this.tasks = []; this.micro = [];
    this.clock = 0; this.seq = 0; this.calls = new Map(); this.phase = 'sync'; this.line = 0;
    // heap model: ids are given when an object is first reachable at a snapshot
    this.ids = new WeakMap(); this.heap = new Map(); this.garbage = new Set(); this.survived = new Map(); this.heapSeq = 0;
    this.shapes = new Map([['', { id: 'C0', props: [], parent: null }]]);
    this.pins = []; this.heapNotes = []; this.globalEnv = null; this.collecting = false;
    const b = (name, impl) => new Builtin(name, impl);
    const ns = obj => Object.assign(Object.create(null), obj);
    this.globals = ns({
      console: ns({ log: b('console.log', (args, line) => this.native('console.log', line, () => {
        const text = args.map(v => (typeof v === 'string' ? v : this.fmt(v))).join(' ');
        this.out.push(text);
        if (this.node) this.pendingSys = ['write', 'console.log writes to stdout'];
        return [undefined, `console.log is pushed, prints "${text}" and is popped`];
      })) }),
      setTimeout: b('setTimeout', ([fn, ms = 0, ...rest], line) => this.native('setTimeout', line, () => {
        this.need(fn, 'setTimeout', line);
        const delay = Math.max(this.node ? 1 : 0, Number(ms) || 0), id = ++this.seq;
        this.timers.push({ key: `t${id}`, fn, args: rest, due: this.clock + delay, order: id, label: `${fnLabel(fn)} · ${delay}ms` });
        return [id, this.node
          ? `setTimeout gives "${fnLabel(fn)}" to libuv's timers for ${delay}ms${Number(ms) ? '' : ' (Node turns 0 into 1ms)'} and returns at once`
          : `setTimeout hands "${fnLabel(fn)}" to the browser's timer (Web APIs) for ${delay}ms and returns at once`];
      })),
      queueMicrotask: b('queueMicrotask', ([fn], line) => this.native('queueMicrotask', line, () => {
        this.need(fn, 'queueMicrotask', line);
        this.queueJob(fnLabel(fn), () => this.callFunction(fn, [], fn.node ? fn.node.line : line, fnLabel(fn)), [fn]);
        return [undefined, `queueMicrotask puts "${fnLabel(fn)}" in the Microtask Queue`];
      })),
      Promise: ns({
        resolve: b('Promise.resolve', ([v]) => (v instanceof Prom ? v : this.settle(new Prom(), 'fulfilled', v))),
        reject: b('Promise.reject', ([v]) => this.settle(new Prom(), 'rejected', v)),
      }),
      Math: ns({
        PI: Math.PI,
        ...Object.fromEntries(['max', 'min', 'floor', 'ceil', 'round', 'abs', 'sqrt', 'random'].map(n => [n, b(`Math.${n}`, args => Math[n](...args))])),
      }),
      NaN: NaN, Infinity: Infinity,
    });
    if (this.node) this.nodeGlobals(b);
  }

  // ---- Node.js: process.nextTick, setImmediate, fs and http on top of libuv and the OS
  nodeGlobals(b) {
    this.ticks = []; this.immediates = []; this.pollQ = []; this.threadWait = []; this.kernel = []; this.nodePhase = null;
    this.threads = Array(NODE_THREADS).fill(null);
    const fs = nsObj({
      readFile: b('fs.readFile', ([path, a2, a3], line) => this.native('fs.readFile', line, () => {
        const cb = isFn(a2) ? a2 : a3;
        this.need(cb, 'fs.readFile', line);
        const t = this.startThread({ key: `io${++this.seq}`, label: `readFile("${path}") \u2192 ${fnLabel(cb)}`, cb, args: this.fileResult(path) });
        return [undefined, t
          ? `fs.readFile hands the work to libuv. Disk reads block, so libuv runs this one on thread-pool thread ${t} of ${NODE_THREADS} (the ${this.os.file} happen there); JavaScript goes on at once`
          : `fs.readFile: all ${NODE_THREADS} thread-pool threads are busy, so this read waits in libuv's queue for a free thread`];
      })),
      readFileSync: b('fs.readFileSync', ([path], line) => this.native('fs.readFileSync', line, () => {
        const [err, text] = this.fileResult(path);
        this.clock += FILE_MS;
        this.pendingSys = ['read', 'readFileSync reads the file on the main thread'];
        if (err) throw new DryRunError(`ENOENT: no such file or directory, open '${path}'`, line);
        return [text, `fs.readFileSync blocks the main thread: the ${this.os.file} run right here and JavaScript waits ${FILE_MS}ms. The event loop can do nothing meanwhile`];
      })),
    });
    const http = nsObj({
      get: b('http.get', ([url, cb], line) => this.native('http.get', line, () => {
        this.need(cb, 'http.get', line);
        const res = nsObj({ statusCode: 200, body: `response from ${url}` });
        this.kernel.push({ key: `io${++this.seq}`, label: `GET ${url} \u2192 ${fnLabel(cb)}`, cb, args: [res], due: this.clock + NET_MS });
        return [undefined, `http.get opens a socket. Network I/O does not block, so no thread is used: libuv asks the OS kernel to watch the socket (${this.os.poller}) and JavaScript goes on`];
      })),
    });
    Object.assign(this.globals, {
      process: nsObj({ nextTick: b('process.nextTick', ([fn, ...args], line) => this.native('process.nextTick', line, () => {
        this.need(fn, 'process.nextTick', line);
        this.ticks.push({ key: `n${++this.seq}`, label: fnLabel(fn), fn, args });
        return [undefined, `process.nextTick puts "${fnLabel(fn)}" in the nextTick queue: it runs as soon as the current JavaScript finishes, even before promise callbacks`];
      })) }),
      setImmediate: b('setImmediate', ([fn, ...args], line) => this.native('setImmediate', line, () => {
        this.need(fn, 'setImmediate', line);
        const id = ++this.seq;
        this.immediates.push({ key: `i${id}`, label: fnLabel(fn), fn, args });
        return [id, `setImmediate puts "${fnLabel(fn)}" in the check queue: it runs in the check phase, right after the poll phase`];
      })),
      require: b('require', ([name], line) => {
        if (name === 'fs') return fs;
        if (name === 'http') return http;
        throw new DryRunError(`require('${name}') is not available in the dry run (only 'fs' and 'http')`, line);
      }),
    });
  }

  fileResult(path) {
    return path in DISK ? [null, DISK[path]] : [nsObj({ code: 'ENOENT', message: `no such file or directory, open '${path}'` }), undefined];
  }

  startThread(op) {
    const i = this.threads.indexOf(null);
    if (i < 0) { this.threadWait.push(op); return 0; }
    this.threads[i] = { ...op, thread: i + 1, done: this.clock + FILE_MS };
    return i + 1;
  }

  // Move every thread-pool job and socket that has finished by time `to` into the poll queue, in time order.
  complete(to) {
    for (;;) {
      const events = [
        ...this.threads.flatMap((t, i) => (t && t.done <= to ? [{ at: t.done, run: () => {
          this.threads[i] = null;
          this.pollQ.push(t);
          const next = this.threadWait.shift();
          if (next) this.threads[i] = { ...next, thread: i + 1, done: t.done + FILE_MS };
        } }] : [])),
        ...this.kernel.filter(k => k.due <= to).map(k => ({ at: k.due, run: () => { this.kernel.splice(this.kernel.indexOf(k), 1); this.pollQ.push(k); } })),
      ].sort((a, b) => a.at - b.at);
      if (!events.length) return;
      events[0].run();
    }
  }

  nextEvent() {
    return Math.min(...this.timers.map(t => t.due), ...this.threads.filter(Boolean).map(t => t.done), ...this.kernel.map(k => k.due));
  }

  runCallback(item, loop, note) {
    const fn = item.fn || item.cb, args = item.args || [];
    const line = fn.node ? fn.node.line : 0;
    this.phase = loop === 'nextTick' ? 'micro' : 'task';
    this.pins.push(fn, ...args);
    this.snap(line, note, { loop });
    try { this.callFunction(fn, args, line, item.label); } finally { this.pins.length -= 1 + args.length; }
    this.safePoint();
  }

  // After each callback Node empties the nextTick queue, then the promise microtasks, until both are empty.
  drainNode() {
    do {
      while (this.ticks.length) this.runCallback(this.ticks.shift(), 'nextTick', 'process.nextTick queue: this callback runs now. Node empties the nextTick queue before any promise microtask');
      this.drainMicro();
    } while (this.ticks.length || this.micro.length);
  }

  // libuv's loop: timers -> (pending) -> poll -> check -> (close), until no timer, I/O or immediate is left.
  nodeLoop() {
    this.drainNode();
    const pending = () => this.timers.length || this.immediates.length || this.pollQ.length || this.threads.some(Boolean) || this.threadWait.length || this.kernel.length;
    while (pending()) {
      this.nodePhase = 'timers';
      for (const t of this.timers.filter(x => x.due <= this.clock).sort((a, b) => a.due - b.due || a.order - b.order)) {
        this.timers.splice(this.timers.indexOf(t), 1);
        this.runCallback(t, 'timers', `libuv event loop, timers phase: the ${t.due}ms timer is due, so "${fnLabel(t.fn)}" runs`);
        this.drainNode();
      }
      this.nodePhase = 'poll';
      this.complete(this.clock);
      if (!this.pollQ.length && !this.immediates.length) {
        const next = this.nextEvent();
        if (next !== Infinity && next > this.clock) {
          this.phase = 'task';
          this.pendingSys = ['wait', 'the main thread sleeps in the kernel'];
          this.snap(0, `Poll phase: nothing is ready, so libuv blocks in the OS (${this.os.wait}) until the next timer or I/O event, ${next - this.clock}ms from now. The main thread sleeps and uses no CPU`, { loop: 'poll' });
          this.clock = next;
          this.complete(this.clock);
        }
      }
      while (this.pollQ.length) {
        const io = this.pollQ.shift();
        this.runCallback(io, 'poll', io.thread
          ? `Poll phase: thread ${io.thread} has finished ${io.label.split(' \u2192')[0]}, so its callback runs on the main thread`
          : this.os.completion
            ? `Poll phase: IOCP hands libuv a completion packet for the socket operation it started (Windows reports finished operations, not "ready to read"), so the callback runs on the main thread`
            : `Poll phase: the OS kernel${this.os.name ? ` (${this.os.poller})` : ''} reports the socket is readable (the response arrived), so libuv reads it and the callback runs on the main thread`);
        this.drainNode();
      }
      this.nodePhase = 'check';
      for (const im of this.immediates.splice(0)) {
        this.runCallback(im, 'check', `Check phase: the setImmediate callback "${im.label}" runs`);
        this.drainNode();
      }
    }
    this.nodePhase = null;
  }

  // ---- snapshots
  fmt(v, depth = 0) {
    if (typeof v === 'string') return JSON.stringify(v);
    if (v instanceof Fn) return `ƒ ${v.name}`;
    if (v instanceof Builtin) return `ƒ ${v.name} [native]`;
    if (v instanceof Prom) return `Promise {<${v.state}>${v.state === 'pending' ? '' : ': ' + this.fmt(v.value, depth + 1)}}`;
    if (Array.isArray(v)) return depth > 1 ? '[…]' : `[${v.map(x => this.fmt(x, depth + 1)).join(', ')}]`;
    if (isObj(v)) return depth > 1 ? '{…}' : `{${Object.keys(v).map(k => `${k}: ${this.fmt(v[k], depth + 1)}`).join(', ')}}`;
    return String(v);
  }

  snap(line, note, extra = {}) {
    if (this.steps.length >= this.max) throw new DryRunError(`Stopped after ${this.max} steps. Is there an endless loop?`, line);
    this.discover();
    const notes = this.heapNotes.splice(0);
    const ref = v => (isHeap(v) && this.ids.has(v) ? { ref: this.ids.get(v) } : {});
    this.steps.push({
      line, note: notes.length ? `${note} \u00B7 ${notes.join(' \u00B7 ')}` : note,
      phase: this.phase, clock: this.clock, loop: extra.loop || null, boot: extra.boot || this.boot || null, gc: extra.gc || null, changed: extra.changed || [],
      stack: this.stack.map(f => ({ key: f.key, name: f.name, scopes: f.envs.map(e => ({
        label: e.label,
        vars: [...e.vars].map(([name, r]) => ({ name, kind: r.kind, tdz: r.value === TDZ, value: r.value === TDZ ? 'TDZ' : this.fmt(r.value), ...ref(r.value) })),
      })) })),
      console: this.out.slice(),
      webapis: this.timers.map(t => ({ key: t.key, label: t.label, due: t.due })),
      micro: this.micro.map(j => ({ key: j.key, label: j.label })),
      tasks: this.tasks.map(t => ({ key: t.key, label: t.label })),
      node: this.node ? {
        phase: this.nodePhase, ticks: this.ticks.map(qItem), immediates: this.immediates.map(qItem), poll: this.pollQ.map(qItem),
        threads: this.threads.map((t, i) => ({ id: i + 1, busy: t ? t.label : null, until: t ? t.done : null })),
        waiting: this.threadWait.map(qItem), kernel: this.kernel.map(k => ({ ...qItem(k), due: k.due })),
      } : null,
      heap: [...this.heap].map(([id, v]) => ({
        id, kind: heapKind(v), label: this.heapLabel(v), shape: isPlain(v) ? this.shapeOf(Object.keys(v)) : null,
        refs: this.heapRefs(v), gen: (this.survived.get(id) || 0) >= SURVIVALS_TO_OLD ? 'old' : 'young', garbage: this.garbage.has(id),
      })),
      shapes: [...this.shapes.values()].map(c => ({ id: c.id, props: c.props.slice(), parent: c.parent })),
      cpu: this.cpuState(),
    });
  }

  // What the CPU did to get from the last step to this one: a call, a return or a system call.
  cpuState() {
    const depth = this.stack.length, prev = this.depth, sys = this.pendingSys, a = this.arch;
    this.depth = depth; this.pendingSys = null;
    if (!a) return null;
    let instr = null, explain = null;
    if (sys && this.sys) {
      const [name, num] = this.sys[sys[0]];
      instr = this.sys.instr;
      explain = num === undefined
        ? `${sys[1]}: ${name} in ntdll.dll runs ${instr}, the CPU switches to kernel mode and Windows does the work (its call numbers change with every build)`
        : `${sys[1]}: ${this.sys.reg} = ${num} (${name}), then ${instr} switches the CPU to kernel mode and the kernel does the work`;
    } else if (depth > prev) { instr = a.call; explain = a.callNote; }
    else if (depth < prev) { instr = 'ret'; explain = a.retNote; }
    return { arch: a.name, sp: a.sp, pc: a.pc, regs: a.regs, frames: depth, instr, explain };
  }

  // ---- heap, hidden classes and garbage collection (a teaching model of V8)
  edges(v) {
    if (Array.isArray(v)) return v;
    if (v instanceof Env) return [...[...v.vars.values()].map(r => r.value), v.parent];
    if (v instanceof Fn) return [v.env];
    if (v instanceof Builtin) return v.refs || [];
    if (v instanceof Prom) return [v.value, ...v.reactions.flatMap(r => [r.onF, r.onR, r.child])];
    if (isPlain(v)) return Object.values(v);
    return [];
  }

  // Roots: the global scope, every frame on the call stack, and whatever the queues still hold.
  reachable() {
    const seen = new Set();
    const todo = [this.globalEnv, ...this.stack.flatMap(f => [...f.envs, f.fn]), ...this.timers.flatMap(t => [t.fn, ...t.args]),
      ...this.tasks.flatMap(t => [t.fn, ...t.args]), ...this.micro.flatMap(j => j.refs), ...this.pins,
      ...(this.node ? [...this.ticks, ...this.immediates, ...this.pollQ, ...this.threads.filter(Boolean), ...this.threadWait, ...this.kernel]
        .flatMap(x => [x.fn || x.cb, ...x.args]) : [])];
    while (todo.length) {
      const v = todo.pop();
      if (!isObj(v) || seen.has(v)) continue;
      seen.add(v);
      todo.push(...this.edges(v));
    }
    return seen;
  }

  discover() {
    for (const v of this.reachable()) {
      if (!isHeap(v) || this.ids.has(v)) continue;
      const id = `#${++this.heapSeq}`;
      this.ids.set(v, id); this.heap.set(id, v);
      if (Array.isArray(v)) this.heapNotes.push(`New in the heap: ${id} array`);
      else if (isPlain(v)) {
        const shape = this.shapeOf(Object.keys(v));
        const twin = [...this.heap].find(([o, w]) => o !== id && isPlain(w) && !this.garbage.has(o) && this.shapeOf(Object.keys(w)) === shape);
        this.heapNotes.push(`New in the heap: ${id} object with hidden class ${shape}${twin ? `, shared with ${twin[0]} (same properties, same order)` : ''}`);
      }
    }
  }

  // Hidden class of an object = its chain of property additions: C0 {} -> C1 {x} -> C2 {x, y}.
  shapeOf(keys) {
    let shape = this.shapes.get('');
    for (let i = 1; i <= keys.length; i++) {
      const k = keys.slice(0, i).join('\u0000');
      if (!this.shapes.has(k)) this.shapes.set(k, { id: `C${this.shapes.size}`, props: keys.slice(0, i), parent: shape.id });
      shape = this.shapes.get(k);
    }
    return shape.id;
  }

  closureVars(f) {
    const out = [];
    for (let e = f.env; e && e !== this.globalEnv; e = e.parent) for (const [name, r] of e.vars) out.push([name, r.value]);
    return out;
  }

  heapLabel(v) {
    if (!(v instanceof Fn)) return this.fmt(v);
    const kept = this.closureVars(v).map(([n, x]) => `${n} = ${x === TDZ ? 'TDZ' : this.fmt(x, 2)}`);
    return `\u0192 ${v.name}${kept.length ? ` (closure keeps ${kept.join(', ')})` : ''}`;
  }

  heapRefs(v) {
    const vals = v instanceof Fn ? this.closureVars(v).map(([, x]) => x) : v instanceof Prom ? this.edges(v) : isHeap(v) ? this.edges(v) : [];
    return [...new Set(vals.filter(x => isHeap(x) && this.ids.has(x) && this.heap.has(this.ids.get(x))).map(x => this.ids.get(x)))];
  }

  // Safe point: no half-done expression holds a value, so whatever is unreachable now is really garbage.
  safePoint(why) {
    if (this.collecting) return;
    const live = this.reachable();
    for (const [id, v] of this.heap) if (!live.has(v)) this.garbage.add(id);
    if (this.garbage.size >= GC_GARBAGE_LIMIT || (why && this.garbage.size)) this.collect(why || `${this.garbage.size} objects are garbage and the young generation is filling up`);
  }

  collect(why) {
    this.collecting = true;
    const ids = [...this.garbage];
    this.snap(this.line, `Garbage collector, mark phase: ${why}. V8 pauses JavaScript and marks every object reachable from the roots (global scope, call stack, queues). ${ids.join(', ')} cannot be reached: they are garbage.`, { gc: { phase: 'mark', ids } });
    for (const id of ids) { this.heap.delete(id); this.garbage.delete(id); this.survived.delete(id); }
    const promoted = [];
    for (const id of this.heap.keys()) {
      const n = (this.survived.get(id) || 0) + 1;
      this.survived.set(id, n);
      if (n === SURVIVALS_TO_OLD) promoted.push(id);
    }
    this.snap(this.line, `Garbage collector, sweep phase: the memory of ${ids.join(', ')} is freed.${promoted.length ? ` ${promoted.join(', ')} survived ${SURVIVALS_TO_OLD} collections, so they move to the old generation.` : ''}`, { gc: { phase: 'sweep', ids } });
    this.collecting = false;
  }

  pushFrame(name, env, fn = null) {
    const f = { key: `f${++this.seq}`, name, envs: env ? [env] : [], fn };
    this.stack.push(f); return f;
  }
  get frame() { return this.stack[this.stack.length - 1]; }

  // A native call shows up on the stack for one step, like console.log in the JSCEP diagram.
  native(name, line, body) {
    this.pushFrame(name, null);
    const [value, note] = body();
    this.snap(line, note);
    this.stack.pop();
    return value;
  }

  need(fn, who, line) { if (!isFn(fn)) throw new DryRunError(`${who} needs a function`, line); }

  // ---- variables
  declare(env, name, kind, value) { env.vars.set(name, { kind, value }); }

  hoist(body, varEnv, lexEnv) {
    for (const name of varNames(body)) if (!varEnv.vars.has(name)) this.declare(varEnv, name, 'var', undefined);
    for (const s of body) {
      if (s.type === 'FuncDecl') this.declare(lexEnv, s.name, 'function', new Fn(s, lexEnv, s.name));
      else if (s.type === 'Var' && s.kind !== 'var') for (const d of s.decls) this.declare(lexEnv, d.name, s.kind, TDZ);
    }
  }

  record(env, name, line) {
    for (let e = env; e; e = e.parent) {
      const r = e.vars.get(name);
      if (r) {
        if (r.value === TDZ) throw new DryRunError(`Cannot access '${name}' before initialization: it is still in the TDZ`, line);
        return r;
      }
    }
    return null;
  }

  lookup(env, name, line) {
    const r = this.record(env, name, line);
    if (r) return r.value;
    if (name in this.globals) return this.globals[name];
    throw new DryRunError(`${name} is not defined`, line);
  }

  assignVar(env, name, value, line) {
    const r = this.record(env, name, line);
    if (!r) throw new DryRunError(`${name} is not defined (declare it with let, const or var first)`, line);
    if (r.kind === 'const') throw new DryRunError(`Assignment to constant variable '${name}'`, line);
    r.value = value;
  }

  initVar(env, name, kind, value) {
    if (kind === 'var') { for (let e = env; e; e = e.parent) if (e.vars.has(name)) { e.vars.get(name).value = value; return; } }
    this.declare(env, name, kind, value);
  }

  // ---- statements; a returned object is a completion signal (return, break, continue)
  runBody(stmts, env) {
    for (const s of stmts) {
      const r = this.runStmt(s, env);
      if (r) return r;
      if (this.stack.filter(f => f.envs.length).length === 1) this.safePoint(); // only between outermost statements
    }
    return null;
  }

  inBlock(env, label, body) {
    const block = new Env(env, label), frame = this.frame;
    frame.envs.push(block);
    try { return body(block); } finally { frame.envs.splice(frame.envs.indexOf(block), 1); }
  }

  runNested(stmt, env) {
    if (stmt.type !== 'Block') return this.runStmt(stmt, env);
    return this.inBlock(env, 'Block', block => { this.hoist(stmt.body, this.funcEnv(env), block); return this.runBody(stmt.body, block); });
  }

  funcEnv(env) { return this.frame.envs[0] || env; }

  runStmt(node, env) {
    this.line = node.line;
    switch (node.type) {
      case 'Empty': case 'FuncDecl': return null; // functions were hoisted already
      case 'Block': return this.runNested(node, env);
      case 'Var': {
        const parts = [];
        for (const d of node.decls) {
          const value = d.init ? this.evaluate(d.init, env) : undefined;
          if (value instanceof Fn && value.name.startsWith('anonymous')) value.name = d.name;
          this.initVar(env, d.name, node.kind, value);
          parts.push(`${d.name} = ${this.fmt(value)}`);
        }
        this.snap(node.line, `${node.kind} ${parts.join(', ')}${node.kind === 'var' ? '' : ' (leaves the TDZ)'}`, { changed: node.decls.map(d => d.name) });
        return null;
      }
      case 'Return': return { type: 'return', value: node.arg ? this.evaluate(node.arg, env) : undefined, line: node.line };
      case 'Break': return { type: 'break' };
      case 'Continue': return { type: 'continue' };
      case 'If': {
        const t = this.truthy(this.evaluate(node.test, env));
        this.snap(node.line, `if (${node.test.src}) is ${t}, so ${t ? 'the if branch runs' : node.alt ? 'the else branch runs' : 'it is skipped'}`);
        const branch = t ? node.then : node.alt;
        return branch ? this.runNested(branch, env) : null;
      }
      case 'While':
        for (;;) {
          const t = this.truthy(this.evaluate(node.test, env));
          this.snap(node.line, `while (${node.test.src}) is ${t}${t ? ': run the body' : ': the loop ends'}`);
          if (!t) return null;
          const r = this.runNested(node.body, env);
          if (r && r.type === 'break') return null;
          if (r && r.type === 'return') return r;
        }
      case 'For': return this.runFor(node, env);
      case 'ForOf': {
        const list = this.evaluate(node.iter, env);
        if (!Array.isArray(list) && typeof list !== 'string') throw new DryRunError('for...of needs an array or a string', node.line);
        this.pins.push(list);
        try {
        for (const item of list) {
          const r = this.inBlock(env, 'Loop', block => {
            this.initVar(block, node.name, node.kind, item);
            this.snap(node.line, `Next item: ${node.name} = ${this.fmt(item)}`, { changed: [node.name] });
            return this.runNested(node.body, block);
          });
          if (r && r.type === 'break') break;
          if (r && r.type === 'return') return r;
        }
        } finally { this.pins.pop(); }
        return null;
      }
      case 'Expr': {
        const e = node.expr;
        this.evaluate(e, env);
        if (e.type !== 'Call' && e.type !== 'New') {
          const t = e.left || e.arg;
          const name = (e.type === 'Assign' || e.type === 'Update') ? this.targetName(t) : null;
          this.snap(node.line, `${e.src}${name ? ` → ${name} is now ${this.fmt(this.lookup(env, name, node.line))}` : ''}`, { changed: name ? [name] : [] });
        }
        return null;
      }
    }
    throw new DryRunError(`${node.type} is not supported in the dry run yet`, node.line);
  }

  targetName(t) { return t.type === 'Id' ? t.name : t.obj.type === 'Id' ? t.obj.name : null; }

  // Each loop turn gets a fresh copy of its let bindings, so closures made inside keep their own value.
  runFor(node, env) {
    const frame = this.frame;
    let iter = new Env(env, 'Loop');
    frame.envs.push(iter);
    try {
      if (node.init) {
        if (node.init.type === 'Var') this.hoist([node.init], this.funcEnv(env), iter);
        this.runStmt(node.init, iter);
      }
      for (;;) {
        if (node.test) {
          const t = this.truthy(this.evaluate(node.test, iter));
          this.snap(node.line, `Loop check (${node.test.src}) is ${t}${t ? ': run the body' : ': the loop ends'}`);
          if (!t) return null;
        }
        const r = this.runNested(node.body, iter);
        if (r && r.type === 'break') return null;
        if (r && r.type === 'return') return r;
        const next = new Env(env, 'Loop');
        for (const [k, rec] of iter.vars) next.vars.set(k, { ...rec });
        frame.envs[frame.envs.indexOf(iter)] = next;
        iter = next;
        if (node.update) {
          this.evaluate(node.update, iter);
          const u = node.update, name = (u.type === 'Update' || u.type === 'Assign') ? this.targetName(u.arg || u.left) : null;
          this.snap(node.line, `Loop update ${u.src}${name ? ` → ${name} = ${this.fmt(this.lookup(iter, name, node.line))}` : ''}`, { changed: name ? [name] : [] });
        }
      }
    } finally { frame.envs.splice(frame.envs.indexOf(iter), 1); }
  }

  // ---- expressions
  truthy(v) { return isObj(v) || isFn(v) ? true : Boolean(v); }

  prim(v) {
    if (Array.isArray(v)) return v.map(x => (x == null ? '' : this.prim(x))).join(',');
    if (isFn(v)) return `function ${v.name}() { … }`;
    if (v instanceof Prom) return '[object Promise]';
    if (isObj(v)) return '[object Object]';
    return v;
  }

  binary(op, a, b) {
    if (op === '===') return a === b;
    if (op === '!==') return a !== b;
    if ((op === '==' || op === '!=') && isObj(a) && isObj(b)) return (a === b) === (op === '==');
    a = this.prim(a); b = this.prim(b);
    switch (op) {
      case '==': return a == b; // eslint-disable-line eqeqeq
      case '!=': return a != b; // eslint-disable-line eqeqeq
      case '+': return a + b;
      case '-': return a - b;
      case '*': return a * b;
      case '/': return a / b;
      case '%': return a % b;
      case '<': return a < b;
      case '>': return a > b;
      case '<=': return a <= b;
      case '>=': return a >= b;
    }
    throw new DryRunError(`Operator ${op} is not supported`, this.line);
  }

  evaluate(node, env) {
    switch (node.type) {
      case 'Lit': return node.value;
      case 'Tpl': return node.quasis.reduce((s, q, i) => s + q + (i < node.exprs.length ? String(this.prim(this.evaluate(node.exprs[i], env))) : ''), '');
      case 'Id': return this.lookup(env, node.name, node.line);
      case 'Arr': return node.items.map(x => this.evaluate(x, env));
      case 'Obj': {
        const o = Object.create(null);
        for (const p of node.props) o[p.key] = this.evaluate(p.value, env);
        return o;
      }
      case 'FuncExpr': return new Fn(node, env, node.name || `anonymous (line ${node.line})`);
      case 'Unary': {
        const v = this.evaluate(node.arg, env);
        if (node.op === '!') return !this.truthy(v);
        if (node.op === 'typeof') return isFn(v) ? 'function' : isObj(v) ? 'object' : typeof v;
        const p = this.prim(v);
        return node.op === '-' ? -p : +p;
      }
      case 'Binary': return this.binary(node.op, this.evaluate(node.left, env), this.evaluate(node.right, env));
      case 'Logical': {
        const a = this.evaluate(node.left, env);
        if (node.op === '&&') return this.truthy(a) ? this.evaluate(node.right, env) : a;
        if (node.op === '||') return this.truthy(a) ? a : this.evaluate(node.right, env);
        return a == null ? this.evaluate(node.right, env) : a;
      }
      case 'Cond': return this.truthy(this.evaluate(node.test, env)) ? this.evaluate(node.a, env) : this.evaluate(node.b, env);
      case 'Assign': {
        let value = this.evaluate(node.right, env);
        if (node.op !== '=') value = this.binary(node.op[0], this.evaluate(node.left, env), value);
        if (value instanceof Fn && value.name.startsWith('anonymous') && node.left.type === 'Id') value.name = node.left.name;
        this.store(node.left, value, env);
        return value;
      }
      case 'Update': {
        const old = Number(this.prim(this.evaluate(node.arg, env)));
        const now = node.op === '++' ? old + 1 : old - 1;
        this.store(node.arg, now, env);
        return node.prefix ? now : old;
      }
      case 'Member': {
        const obj = this.evaluate(node.obj, env);
        return this.getProp(obj, node.computed ? this.evaluate(node.prop, env) : node.prop.value, node.line);
      }
      case 'Call': {
        let fn;
        if (node.callee.type === 'Member') {
          const obj = this.evaluate(node.callee.obj, env);
          const key = node.callee.computed ? this.evaluate(node.callee.prop, env) : node.callee.prop.value;
          fn = this.getProp(obj, key, node.line);
        } else fn = this.evaluate(node.callee, env);
        const args = node.args.map(a => this.evaluate(a, env));
        return this.callFunction(fn, args, node.line, node.src);
      }
      case 'New': {
        if (node.callee.type !== 'Id' || node.callee.name !== 'Promise') throw new DryRunError('Only "new Promise(...)" is supported in the dry run', node.line);
        const [executor] = node.args.map(a => this.evaluate(a, env));
        this.need(executor, 'new Promise', node.line);
        const p = new Prom();
        const settler = (name, state, verb) => Object.assign(new Builtin(name, ([v], line) => this.native(name, line, () => {
          this.settle(p, state, v);
          return [undefined, `${name}(${this.fmt(v)}) ${verb} the promise; its ${state === 'fulfilled' ? '.then' : '.catch'} callbacks move to the Microtask Queue`];
        })), { refs: [p] });
        this.callFunction(executor, [settler('resolve', 'fulfilled', 'fulfills'), settler('reject', 'rejected', 'rejects')], node.line, 'Promise executor');
        return p;
      }
    }
    throw new DryRunError(`${node.type} is not supported in the dry run yet`, node.line);
  }

  store(target, value, env) {
    if (target.type === 'Id') return this.assignVar(env, target.name, value, target.line);
    const obj = this.evaluate(target.obj, env);
    const key = target.computed ? this.evaluate(target.prop, env) : target.prop.value;
    if (isPlain(obj) && !Object.prototype.hasOwnProperty.call(obj, key)) {
      const before = this.shapeOf(Object.keys(obj));
      obj[key] = value;
      this.heapNotes.push(`${this.ids.get(obj) || 'The object'} gets a new property "${key}": its hidden class changes ${before} \u2192 ${this.shapeOf(Object.keys(obj))}`);
      return;
    }
    if (Array.isArray(obj) || isPlain(obj)) { obj[key] = value; return; }
    throw new DryRunError(`Cannot set property '${key}' of ${this.fmt(obj)}`, target.line);
  }

  getProp(obj, key, line) {
    if (obj == null) throw new DryRunError(`Cannot read properties of ${obj} (reading '${key}')`, line);
    const b = (name, impl) => new Builtin(name, impl);
    if (Array.isArray(obj)) {
      if (key === 'length') return obj.length;
      if (/^\d+$/.test(String(key))) return obj[key];
      const each = (name, fn, l, visit) => obj.forEach((x, i) => visit(this.callFunction(fn, [x, i, obj], l, `${name} callback`), x));
      const methods = {
        push: args => obj.push(...args), pop: () => obj.pop(), shift: () => obj.shift(), unshift: args => obj.unshift(...args),
        includes: ([v]) => obj.includes(v), indexOf: ([v]) => obj.indexOf(v), join: ([s]) => obj.map(x => this.prim(x)).join(s ?? ','),
        slice: ([a, z]) => obj.slice(a, z), reverse: () => obj.reverse(),
        forEach: ([fn], l) => { this.need(fn, 'forEach', l); each('forEach', fn, l, () => {}); },
        map: ([fn], l) => { this.need(fn, 'map', l); const r = []; each('map', fn, l, v => r.push(v)); return r; },
        filter: ([fn], l) => { this.need(fn, 'filter', l); const r = []; each('filter', fn, l, (v, x) => { if (this.truthy(v)) r.push(x); }); return r; },
        reduce: ([fn, init], l) => {
          this.need(fn, 'reduce', l);
          let acc = init, start = 0;
          if (init === undefined) { acc = obj[0]; start = 1; }
          for (let i = start; i < obj.length; i++) acc = this.callFunction(fn, [acc, obj[i], i, obj], l, 'reduce callback');
          return acc;
        },
      };
      return methods[key] ? b(`Array.${key}`, methods[key]) : undefined;
    }
    if (typeof obj === 'string') {
      if (key === 'length') return obj.length;
      if (/^\d+$/.test(String(key))) return obj[key];
      const methods = ['toUpperCase', 'toLowerCase', 'includes', 'slice', 'split', 'trim', 'indexOf', 'repeat', 'startsWith', 'endsWith'];
      return methods.includes(key) ? b(`String.${key}`, args => obj[key](...args)) : undefined;
    }
    if (obj instanceof Prom) {
      if (key === 'then') return b('then', ([onF, onR], l) => this.native('.then', l, () => this.then(obj, onF, onR)));
      if (key === 'catch') return b('catch', ([onR], l) => this.native('.catch', l, () => this.then(obj, undefined, onR)));
      return undefined;
    }
    if (isFn(obj)) return key === 'name' ? obj.name : undefined;
    if (isObj(obj)) return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
    return undefined;
  }

  callFunction(fn, args, line, label) {
    if (fn instanceof Builtin) return fn.impl(args, line);
    if (!(fn instanceof Fn)) throw new DryRunError(`${label || 'This value'} is not a function`, line);
    if (this.stack.length > 60) throw new DryRunError('Maximum call stack size exceeded (the recursion never stops)', line);
    const n = (this.calls.get(fn.name) || 0) + 1;
    this.calls.set(fn.name, n);
    const env = new Env(fn.env, `${fn.name}()`);
    fn.node.params.forEach((p, i) => this.declare(env, p, 'param', args[i]));
    this.hoist(fn.node.body.body, env, env);
    const frame = this.pushFrame(`${fn.name} #${n}`, env, fn);
    const params = fn.node.params.map((p, i) => `${p} = ${this.fmt(args[i])}`).join(', ');
    this.snap(line, `${label || fn.name} runs: a new Function Execution Context "${frame.name}" is pushed${params ? `. Parameters: ${params}` : ''}`, { changed: fn.node.params });
    const r = this.runBody(fn.node.body.body, env);
    const value = r && r.type === 'return' ? r.value : undefined;
    this.stack.pop();
    this.snap(r && r.line ? r.line : fn.node.body.endLine, `${frame.name} returns ${this.fmt(value)} and is popped. Its local variables are gone unless a closure keeps them.`);
    return value;
  }

  // ---- promises and the event loop
  queueJob(label, job, refs) { const id = ++this.seq; this.micro.push({ key: `m${id}`, label, job, refs }); }

  settle(p, state, value) {
    if (p.state !== 'pending') return p;
    if (state === 'fulfilled' && value instanceof Prom) { // adopt the inner promise's result
      this.react(value, { onF: undefined, onR: undefined, child: p, label: 'adopt inner promise' });
      return p;
    }
    p.state = state; p.value = value;
    for (const r of p.reactions.splice(0)) this.react(p, r);
    return p;
  }

  react(p, r) {
    if (p.state === 'pending') { p.reactions.push(r); return; }
    const handler = p.state === 'fulfilled' ? r.onF : r.onR;
    this.queueJob(r.label, () => {
      if (isFn(handler)) {
        const result = this.callFunction(handler, [p.value], handler.node ? handler.node.line : this.line, r.label);
        this.settle(r.child, 'fulfilled', result);
      } else this.settle(r.child, p.state, p.value);
    }, [handler, p, r.child]);
  }

  then(p, onF, onR) {
    const child = new Prom();
    const label = `${onF ? '.then' : '.catch'}(${fnLabel(onF || onR)})`;
    const wasPending = p.state === 'pending';
    this.react(p, { onF, onR, child, label });
    return [child, wasPending
      ? `${label} is registered. The promise is still pending, so the callback waits`
      : `${label}: the promise is already ${p.state}, so the callback goes straight to the Microtask Queue`];
  }

  drainMicro() {
    while (this.micro.length) {
      const m = this.micro.shift();
      this.phase = 'micro';
      this.pins.push(...m.refs);
      this.snap(this.line, `Event loop: the call stack is empty, so microtask "${m.label}" runs. Microtasks always run before the next task.`, { loop: 'micro' });
      try { m.job(); } finally { this.pins.length -= m.refs.length; }
      this.safePoint();
    }
  }

  eventLoop() {
    this.drainMicro();
    for (;;) {
      if (!this.tasks.length) {
        if (!this.timers.length) break;
        const due = Math.min(...this.timers.map(t => t.due));
        this.clock = due;
        const ready = this.timers.filter(t => t.due <= due).sort((a, b) => a.order - b.order);
        this.timers = this.timers.filter(t => t.due > due);
        this.tasks.push(...ready);
        this.phase = 'task';
        this.snap(0, `${due}ms have passed: the timer finishes and "${ready.map(t => fnLabel(t.fn)).join('", "')}" moves from the Web APIs to the Task Queue`, { loop: 'timer' });
      }
      const task = this.tasks.shift();
      this.phase = 'task';
      const line = task.fn.node ? task.fn.node.line : 0;
      this.snap(line, `Event loop: the stack is empty and no microtasks wait, so it takes "${fnLabel(task.fn)}" from the Task Queue`, { loop: 'task' });
      this.pins.push(task.fn, ...task.args);
      try { this.callFunction(task.fn, task.args, line, `Timer callback ${fnLabel(task.fn)}`); } finally { this.pins.length -= 1 + task.args.length; }
      this.safePoint();
      this.drainMicro();
    }
  }

  start(program) {
    const g = new Env(null, 'Global');
    this.globalEnv = g; // the global scope stays a GC root even after the GEC is popped
    this.hoist(program.body, g, g);
    this.pushFrame('Global (GEC)', g);
    this.snap(0, 'Creation phase: the Global Execution Context (GEC) is pushed. Functions are hoisted whole, var starts as undefined, let/const wait in the TDZ.');
    this.runBody(program.body, g);
    this.stack.pop();
    this.snap(0, this.node
      ? 'All synchronous code has run, so the GEC is popped. Node now runs process.nextTick callbacks, then promise microtasks, then starts the libuv event loop.'
      : 'All synchronous code has run, so the GEC is popped. Now the event loop takes over.', { loop: 'idle' });
    if (this.node) this.nodeLoop(); else this.eventLoop();
    this.safePoint('the program is idle, so V8 uses the idle time to collect garbage');
    this.phase = 'done';
    this.snap(0, this.node
      ? `Done: no timer, I/O or callback is left, so the libuv loop exits and the Node.js process ends${this.os.name ? `: it calls ${this.os.exit} and ${this.os.name} frees all its memory` : ''}.`
      : 'Done: the call stack, Microtask Queue, Task Queue and Web APIs are all empty.');
  }
}

/** Run `source` and return every step. A problem in the code comes back as `error`, never as a throw. */
function trace(source, { maxSteps = 2000, ts = false, runtime = 'browser', os = null, arch = null } = {}) {
  if (os !== null && !(os in OSES && os !== 'generic')) throw new TypeError(`os must be 'linux', 'mac' or 'windows', not ${JSON.stringify(os)}`);
  if (arch !== null && !(arch in ARCHES)) throw new TypeError(`arch must be 'x64' or 'arm64', not ${JSON.stringify(arch)}`);
  const m = new Machine(maxSteps, runtime, os, arch);
  try {
    const parser = new Parser(source, 1, ts), program = parser.program();
    const stages = os ? bootStages(OSES[os], m.node, ts, m.arch) : [];
    const labels = stages.map(([label]) => label), boot = at => ({ os: OSES[os].name, poller: OSES[os].poller, stages: labels, at });
    stages.forEach(([, note], at) => {
      if (!note) return;
      m.phase = 'boot';
      m.snap(0, `Process start on ${OSES[os].name}: ${note}`, { boot: boot(at) });
    });
    m.phase = 'sync';
    if (ts) {
      const n = parser.erased.length;
      m.phase = 'compile';
      m.snap(0, `Compile time: tsc reads the TypeScript and erases ${n} piece${n === 1 ? '' : 's'} of type information (annotations, interfaces, type aliases, "as"). What is left is plain JavaScript, and that is all V8 ever runs: types do not exist at run time.`, { boot: os ? boot(labels.length - 2) : null });
      m.phase = 'sync';
    }
    m.boot = os ? boot(labels.length - 1) : null;
    m.start(program);
    return { steps: m.steps, error: null };
  } catch (e) {
    if (!(e instanceof DryRunError)) throw e;
    const error = { message: e.message, line: e.line || m.line };
    if (m.steps.length < maxSteps) { m.phase = 'error'; m.snap(error.line, `Error: ${e.message}`); }
    return { steps: m.steps, error };
  }
}

const api = { trace, parse, tokenize, compileTs, DryRunError };
if (typeof module === 'object' && module.exports) module.exports = api;
else root.JSCEPDryRun = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
