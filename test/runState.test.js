'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

// The browser module has no imports, so it can be loaded straight from its source.
const load = () => import('data:text/javascript,' + encodeURIComponent(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'runState.js'), 'utf8')));

const row = (over = {}) => ({ enabled: true, runningSince: null, lastRunAt: '2026-11-27T23:00:00.000Z', lastStatus: 'ok', lastError: null, ...over });
const pressed = (over = {}) => ({ since: 1000000, before: '2026-11-27T23:00:00.000Z', started: false, ...over });

test('Run now button: idle, then waiting for the scheduler, then running, then the result', async () => {
  const { runState, runLabel } = await load();
  const idle = runState(row(), undefined);
  assert.strictEqual(idle.phase, 'idle');
  assert.strictEqual(runLabel(idle, 0), 'Run now');

  const waiting = runState(row(), pressed());
  assert.strictEqual(waiting.phase, 'waiting');
  assert.strictEqual(runLabel(waiting, 1000000 + 4000), 'Waiting... 4s');

  const running = runState(row({ runningSince: '2026-11-30T05:00:00.000Z' }), pressed());
  assert.strictEqual(running.phase, 'running');
  assert.strictEqual(runLabel(running, 1000000 + 65000), 'Running... 1m 05s', 'counts from the press, like the report screen');

  const done = runState(row({ lastRunAt: '2026-11-30T05:00:00.000Z' }), pressed({ started: true }));
  assert.deepStrictEqual({ phase: done.phase, ok: done.ok }, { phase: 'done', ok: true });
});

test('a run that finished between two checks still counts as done, with its error', async () => {
  const { runState } = await load();
  const s = runState(row({ lastRunAt: '2026-11-30T05:00:00.000Z', lastStatus: 'error', lastError: 'ENOSPC', enabled: false }), pressed());
  assert.deepStrictEqual(s, { phase: 'done', ok: false, error: 'ENOSPC' });
});

test('the new result is shown only after the run has let go', async () => {
  const { runState } = await load();
  assert.strictEqual(runState(row({ runningSince: '2026-11-30T05:00:00.000Z', lastRunAt: '2026-11-30T05:00:00.000Z' }), pressed()).phase, 'running');
});

test('a run that stops without recording a result is reported, not left waiting', async () => {
  const { runState } = await load();
  const s = runState(row(), pressed({ started: true }));
  assert.strictEqual(s.phase, 'done');
  assert.strictEqual(s.ok, false);
});

test('pausing before the run starts stops the waiting', async () => {
  const { runState } = await load();
  assert.strictEqual(runState(row({ enabled: false }), pressed()).phase, 'idle');
});

test('a scheduled run (nobody pressed) counts from the server start time', async () => {
  const { runState, runLabel } = await load();
  const s = runState(row({ runningSince: '2026-11-30T05:00:00.000Z' }), undefined);
  assert.strictEqual(runLabel(s, Date.parse('2026-11-30T05:00:09.000Z')), 'Running... 9s');
});
