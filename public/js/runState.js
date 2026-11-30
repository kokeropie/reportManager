// What a subscription's "Run now" button shows. No imports and no DOM, so it can be tested without a browser.
//   row: one subscription from GET /subscriptions
//   manual: a "Run now" press still being followed: { since: ms of the press, before: lastRunAt at the press,
//           started: true once the run has been seen running }, or undefined
export function runState(row, manual) {
  // A new lastRunAt means the run has recorded its result; wait until it has also let go.
  if (manual && !row.runningSince && row.lastRunAt !== manual.before) return { phase: 'done', ok: row.lastStatus === 'ok', error: row.lastError };
  if (row.runningSince) return { phase: 'running', since: manual ? manual.since : Date.parse(row.runningSince) };
  if (!manual) return { phase: 'idle' };
  if (manual.started) return { phase: 'done', ok: false, error: 'The run ended without a result' };
  if (!row.enabled) return { phase: 'idle' }; // paused before the scheduler picked it up
  return { phase: 'waiting', since: manual.since }; // the scheduler runs one batch at a time
}

export function duration(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  return sec < 60 ? sec + 's' : Math.floor(sec / 60) + 'm ' + String(sec % 60).padStart(2, '0') + 's';
}

export function runLabel(state, now) {
  if (state.phase === 'waiting') return 'Waiting... ' + duration(now - state.since);
  if (state.phase === 'running') return 'Running... ' + duration(now - state.since);
  return 'Run now';
}
