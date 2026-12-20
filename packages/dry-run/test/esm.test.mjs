import test from 'node:test';
import assert from 'node:assert/strict';
import api, { trace, DryRunError } from 'jscep-dry-run';

test('ESM entry exposes the same API as the CommonJS file', () => {
  assert.equal(typeof trace, 'function');
  assert.equal(api.trace, trace);
  assert.ok(new DryRunError('x', 3) instanceof Error);
  assert.deepEqual(trace('console.log(1 + 1)').steps.at(-1).console, ['2']);
});
