// ES module entry. The tracer itself lives in dry-run.js, which also works as a plain <script> (window.JSCEPDryRun).
import api from './dry-run.js';

export const { trace, parse, tokenize, compileTs, DryRunError } = api;
export default api;
