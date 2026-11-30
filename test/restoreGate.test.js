'use strict';
// Scheduled reports that read a database DB Sync reloads wait for that restore (deadline 08:00).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRestoreGate, RESTORE_MISSED } = require('../src/subscriptions/restoreGate');
const { createScheduler } = require('../src/subscriptions/scheduler');
const { createSubscriptionService } = require('../src/subscriptions/service');

const L = (d, h, min = 0) => new Date(2026, 11, d, h, min); // December 2026, server local time

const config = (over = {}) => ({
  enabled: 1, dst_host: '', my_host: 'localhost', my_port: 3306,
  items: JSON.stringify([{ prefix: 'dev_arjuna', database: 'dev_arjuna' }, { prefix: 'dev_kenji', database: 'dev_kenji' }]),
  next_sync_at: L(2, 3, 30), ...over,
});
// the state of DB Sync, changeable while a test runs
const syncState = (over = {}) => ({ cfg: config(), last: { status: 'ok' }, ...over });
const syncDb = (state) => ({
  one: async (sql) => {
    if (/FROM dbsync_config/.test(sql)) return state.cfg;
    if (/FROM dbsync_runs/.test(sql)) return state.last;
    throw new Error('unexpected SQL ' + sql);
  },
});

const kenji = { conn_type: 'mysql', conn_host: '127.0.0.1', conn_port: 3306, conn_db: 'dev_kenji' };
const due = (when, over = kenji) => ({ ...over, next_run_at: when });
const decide = async (state, now, sub, opts = {}) => (await createRestoreGate({ db: syncDb(state), localNames: ['10.10.32.64', 'mis'], ...opts })(now))(sub);

test('only connections that read a reloaded database are held', async () => {
  const state = syncState({ last: { status: 'running' } });
  const at = (conn) => decide(state, L(1, 6), due(L(1, 6), { ...kenji, ...conn }));
  for (const conn of [{}, { conn_host: 'localhost' }, { conn_host: '10.10.32.64' }, { conn_host: 'MIS' }, { conn_db: 'dev_arjuna' }, { conn_db: 'DEV_KENJI' }]) {
    assert.strictEqual(await at(conn), 'wait', JSON.stringify(conn));
  }
  for (const conn of [{ conn_type: 'mssql' }, { conn_host: '10.10.200.8' }, { conn_db: 'admin_dbvisa' }, { conn_port: 3307 }, { conn_type: null, conn_host: null, conn_port: null, conn_db: null }]) {
    assert.strictEqual(await at(conn), 'run', JSON.stringify(conn));
  }
});

test('DB Sync restoring on another server: connections to that server are held, local ones are not', async () => {
  const state = syncState({ cfg: config({ dst_host: '10.9.9.9' }), last: { status: 'running' } });
  assert.strictEqual(await decide(state, L(1, 6), due(L(1, 6), { ...kenji, conn_host: '10.9.9.9' })), 'wait');
  assert.strictEqual(await decide(state, L(1, 6), due(L(1, 6))), 'run');
});

test('a finished restore, also one with ignored SQL errors, lets the report run', async () => {
  for (const status of ['ok', 'warning']) assert.strictEqual(await decide(syncState({ last: { status } }), L(1, 6), due(L(1, 6))), 'run');
  assert.strictEqual(await decide(syncState({ last: null }), L(1, 6), due(L(1, 6))), 'run', 'never ran yet');
  assert.strictEqual(await decide(syncState({ cfg: null }), L(1, 6), due(L(1, 6))), 'run', 'DB Sync never set up');
});

test('before 08:00 a running, not yet started, failed or stopped restore means wait', async () => {
  for (const last of [{ status: 'running' }, { status: 'error' }, { status: 'stopped' }]) {
    assert.strictEqual(await decide(syncState({ last }), L(1, 7, 59), due(L(1, 6))), 'wait', last.status);
  }
  const notStarted = syncState({ cfg: config({ next_sync_at: L(1, 3, 30) }) });
  assert.strictEqual(await decide(notStarted, L(1, 3, 30), due(L(1, 3, 30))), 'wait');
  assert.strictEqual(await decide(syncState(), L(1, 6), due(L(1, 6)), { syncing: () => true }), 'wait', 'just started, no history row yet');
});

test('at 08:00 a report that was due earlier is not run', async () => {
  for (const last of [{ status: 'running' }, { status: 'error' }, { status: 'stopped' }]) {
    assert.strictEqual(await decide(syncState({ last }), L(1, 8), due(L(1, 6))), 'skip', last.status);
  }
  assert.strictEqual(await decide(syncState({ last: { status: 'ok' } }), L(1, 8), due(L(1, 6))), 'run', 'finished in time');
});

test('due after the deadline (later schedule or Run now): waits during a restore, is not run after a failed one', async () => {
  assert.strictEqual(await decide(syncState({ last: { status: 'running' } }), L(1, 10), due(L(1, 10))), 'wait');
  assert.strictEqual(await decide(syncState({ last: { status: 'error' } }), L(1, 10), due(L(1, 10))), 'skip');
});

test('with DB Sync switched off only a restore that is running holds reports', async () => {
  const cfg = config({ enabled: 0 });
  assert.strictEqual(await decide(syncState({ cfg, last: { status: 'error' } }), L(1, 10), due(L(1, 10))), 'run');
  assert.strictEqual(await decide(syncState({ cfg, last: { status: 'running' } }), L(1, 6), due(L(1, 6))), 'wait');
});

// ---- with the real scheduler ----

const sub = (id, over = {}) => ({
  id, user_id: 7, report_id: id, name: 'Sub ' + id, params: '{}', format: 'csv', schedule: JSON.stringify({ type: 'daily', time: '06:00' }), folder: '',
  enabled: 1, next_run_at: L(1, 6), failures: 4, report_name: 'R' + id, username: 'u', role: 'viewer', user_disabled: 0, folder_is_system: 0, ...kenji, ...over,
});
const other = { conn_type: 'mssql', conn_host: '10.10.200.4', conn_port: 1433, conn_db: 'PTES' };
const grid = { columns: [{ name: 'a', width: 1 }], heading: [], rows: [{ kind: 'detail', cells: [{ value: 1 }] }], rowCount: 1 };

function world(subs, state, start) {
  const runRows = [];
  const exported = [];
  const audits = [];
  const sync = syncDb(state);
  const find = (id) => subs.find((s) => s.id === id);
  const db = {
    query: async (sql, p) => {
      if (/UPDATE subscriptions SET next_run_at/.test(sql)) {
        const s = find(p.id);
        if (+s.next_run_at !== +p.old) return Object.assign([], { affectedRows: 0 });
        s.next_run_at = p.next; return Object.assign([], { affectedRows: 1 });
      }
      if (/FROM subscriptions s/.test(sql)) {
        const limit = Number((/LIMIT (\d+)/.exec(sql) || [0, Infinity])[1]);
        return subs.filter((s) => s.enabled && s.next_run_at <= p.now).sort((a, b) => a.next_run_at - b.next_run_at || a.id - b.id).slice(0, limit).map((s) => ({ ...s }));
      }
      if (/INSERT INTO subscription_runs/.test(sql)) { runRows.push(p); return []; }
      if (/UPDATE subscriptions SET last_run_at/.test(sql)) {
        const s = find(p.id); Object.assign(s, { last_run_at: p.started, last_status: p.status, last_error: p.error });
        if (/failures =/.test(sql)) s.failures = p.failed ? s.failures + 1 : 0;
        if (/enabled =/.test(sql) && p.failed && s.failures >= p.max) s.enabled = 0;
        return [];
      }
      return [];
    },
    one: async (sql, p) => (/MIN\(next_run_at\)/.test(sql) ? { t: new Date(Math.min(...subs.filter((s) => s.enabled).map((s) => +s.next_run_at))) } : sync.one(sql, p)),
  };
  const clock = { t: start };
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-'));
  const scheduler = createScheduler({
    db, outputDir, now: () => clock.t, log: { error() {} },
    runs: { exportData: async (id) => { exported.push(id); return { reportName: 'R', grid }; } },
    audit: { log: async (e) => audits.push(e) },
    gate: createRestoreGate({ db: sync, localNames: [] }),
  });
  return { db, scheduler, clock, exported, runRows, audits, find, outputDir };
}

test('scheduler: held reports stay queued while others run, then run once the restore has finished', async () => {
  const state = syncState({ last: { status: 'running' } });
  const subs = [...Array.from({ length: 25 }, (_, i) => sub(i + 1)), sub(100, other)];
  const w = world(subs, state, L(1, 6));
  assert.strictEqual(await w.scheduler.tick(), 1);
  assert.deepStrictEqual(w.exported, [100], 'more than 20 held reports must not crowd out the others');
  assert.deepStrictEqual(w.find(1).next_run_at, L(1, 6), 'still due');
  assert.strictEqual(w.scheduler.isHeld(1), true);
  assert.strictEqual(w.scheduler.isHeld(100), false);
  assert.strictEqual(await w.scheduler.nextDelay(), 30000, 'looks again in 30 seconds instead of spinning');

  state.last = { status: 'warning' };
  w.clock.t = L(1, 6, 5);
  assert.strictEqual(await w.scheduler.tick(), 20, 'one batch of 20');
  assert.strictEqual(await w.scheduler.nextDelay(), 1000, 'the rest follows straight away');
  assert.strictEqual(await w.scheduler.tick(), 5);
  assert.strictEqual(w.exported.length, 26);
  assert.strictEqual(w.scheduler.isHeld(1), false);
});

test('scheduler: at 08:00 a held report is recorded as failed, not run, and does not count toward auto-pause', async () => {
  const subs = [sub(1)];
  const w = world(subs, syncState({ last: { status: 'error' } }), L(1, 7, 59));
  assert.strictEqual(await w.scheduler.tick(), 0);
  assert.strictEqual(w.runRows.length, 0);
  w.clock.t = L(1, 8);
  await w.scheduler.tick();
  assert.deepStrictEqual(w.exported, []);
  assert.strictEqual(w.runRows.length, 1);
  assert.strictEqual(w.runRows[0].status, 'error');
  assert.strictEqual(w.runRows[0].error, RESTORE_MISSED);
  assert.match(RESTORE_MISSED, /^Database restore not finished/);
  const s = w.find(1);
  assert.strictEqual(s.failures, 4, 'one more would have paused it');
  assert.strictEqual(s.enabled, 1);
  assert.strictEqual(s.last_error, RESTORE_MISSED);
  assert.deepStrictEqual(s.next_run_at, L(2, 6), 'back on its normal schedule');
  assert.deepStrictEqual({ action: w.audits[0].action, status: w.audits[0].status, error: w.audits[0].error }, { action: 'scheduled-run', status: 'error', error: RESTORE_MISSED });
  assert.strictEqual(fs.existsSync(path.join(w.outputDir, '7')), false, 'no file');
  assert.strictEqual(w.scheduler.isHeld(1), false);
});

test('subscription list says which ones are waiting for the restore', async () => {
  const row = { id: 1, report_id: 1, report_name: 'R', name: 'n', format: 'csv', params: '{}', schedule: '{"type":"daily","time":"06:00"}', folder: '', enabled: 1, failures: 0 };
  const service = createSubscriptionService({ db: { query: async () => [row, { ...row, id: 2 }] }, reports: {}, outputDir: os.tmpdir(), waitingForRestore: (id) => id === 1 });
  assert.deepStrictEqual((await service.list(7)).map((s) => s.waitingForRestore), [true, false]);
});
