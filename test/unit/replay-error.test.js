import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchesExpectedReplayError } from '../../src/domain/replay.js';

test('a replay error requires the declared status and every typed JSON field', () => {
  const rule = { status: 503, jsonFields: { ok: false, kind: 'missing' } };
  const resp = { status: 503, headers: { 'content-type': 'application/json; charset=utf-8' },
    body: '{"ok":false,"kind":"missing"}' };
  assert.equal(matchesExpectedReplayError(rule, resp), true);
  for (const delta of [
    { status: 502 }, { headers: { 'content-type': 'text/html' } },
    { body: '<html>outage</html>' }, { body: 'null' }, { body: '{"ok":"false","kind":"missing"}' },
    { body: '{"ok":false}' },
  ]) assert.equal(matchesExpectedReplayError(rule, { ...resp, ...delta }), false);
  assert.equal(matchesExpectedReplayError(undefined, resp), false);
});
