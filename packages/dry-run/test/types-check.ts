// Compile-only check that index.d.ts describes real usage: npm run typecheck
import { trace, compileTs, type TraceStep } from '../index.js';

const result = trace('let a = 1;', { maxSteps: 100 });
const last: TraceStep | undefined = result.steps[result.steps.length - 1];
const top = last?.stack.at(-1);
const names: string[] = top ? top.scopes.flatMap(s => s.vars.map(v => `${v.name}:${v.kind}`)) : [];
const message: string | undefined = result.error?.message;
const old: string[] = last ? last.heap.filter(o => o.gen === 'old' && !o.garbage).map(o => `${o.id} ${o.shape ?? ''}`) : [];
const freed: string[] = result.steps.flatMap(s => (s.gc?.phase === 'sweep' ? s.gc.ids : []));
const js: string = compileTs('let a: number = 1;').js;
const tsSteps = trace('let a: number = 1;', { ts: true }).steps.filter(s => s.phase === 'compile').length;
const busy: number = trace('', { runtime: 'node' }).steps.reduce((n, s) => n + (s.node ? s.node.threads.filter(t => t.busy).length : 0), 0);
const stages: string[] = trace('', { os: 'windows' }).steps[0].boot?.stages ?? [];
const instrs = trace('console.log(1);', { runtime: 'node', os: 'linux', arch: 'arm64' }).steps.map(s => s.cpu?.instr ?? null);
export { instrs, stages, names, message, old, freed, js, tsSteps, busy };
