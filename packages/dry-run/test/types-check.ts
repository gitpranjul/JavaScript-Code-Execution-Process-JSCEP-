// Compile-only check that index.d.ts describes real usage: npm run typecheck
import { trace, type TraceStep } from '../index.js';

const result = trace('let a = 1;', { maxSteps: 100 });
const last: TraceStep | undefined = result.steps[result.steps.length - 1];
const top = last?.stack.at(-1);
const names: string[] = top ? top.scopes.flatMap(s => s.vars.map(v => `${v.name}:${v.kind}`)) : [];
const message: string | undefined = result.error?.message;
export { names, message };
