'use strict';
// DB Sync reloads some databases at night. A scheduled report that reads one of them must not run before that restore
// has finished, or it would save old or half-loaded data. This decides, for each due subscription:
//   'run'  - go ahead
//   'wait' - leave it due and look again later
//   'skip' - give up on this run and record it as failed (the deadline passed)
const os = require('os');

const RESTORE_MISSED = 'Database restore not finished, so the report was not run. Press Run now after the restore has completed.';
const DEADLINE = '08:00'; // server local time
const FINISHED = ['ok', 'warning']; // warning = finished, SQL errors ignored
const LOOPBACK = ['localhost', '127.0.0.1', '::1'];

// Names a connection may use for this machine.
const ownNames = () => [os.hostname(), ...Object.values(os.networkInterfaces()).flat().map((i) => i.address)];

// Does the report's connection (conn_* columns) read a database that DB Sync restores?
function readsReloaded(sub, cfg, local) {
  if (sub.conn_type !== 'mysql' || Number(sub.conn_port) !== Number(cfg.my_port)) return false;
  let items = [];
  try { items = JSON.parse(cfg.items); } catch (e) { return false; }
  const database = String(sub.conn_db).toLowerCase();
  if (!items.some((i) => String(i.database).toLowerCase() === database)) return false;
  const mysql = String(cfg.my_host).trim().toLowerCase(); // as seen from the machine that restores
  const server = LOOPBACK.includes(mysql) ? String(cfg.dst_host || 'localhost').trim().toLowerCase() : mysql;
  const host = String(sub.conn_host).trim().toLowerCase();
  return local.has(server) ? local.has(host) : host === server;
}

// syncing(): true while this process is running a restore (covers the moment before its history row exists).
function createRestoreGate({ db, syncing = () => false, localNames = ownNames(), deadline = DEADLINE }) {
  const local = new Set([...LOOPBACK, ...localNames.map((n) => String(n).toLowerCase())]);
  const [hour, minute] = deadline.split(':').map(Number);

  // 'done' | 'running' | 'pending' (due, not started) | 'failed' (also stopped)
  async function restoreState(cfg, now) {
    const last = await db.one("SELECT status FROM dbsync_runs WHERE kind = 'sync' ORDER BY id DESC LIMIT 1");
    if (syncing() || (last && last.status === 'running')) return 'running';
    if (!cfg.enabled) return 'done'; // no nightly restore is expected
    if (cfg.next_sync_at && new Date(cfg.next_sync_at) <= now) return 'pending';
    return last && !FINISHED.includes(last.status) ? 'failed' : 'done';
  }

  // Reads DB Sync's state once and returns the decision for one subscription row.
  return async function gate(now) {
    const cfg = await db.one('SELECT enabled, dst_host, my_host, my_port, items, next_sync_at FROM dbsync_config WHERE id = 1');
    const state = cfg ? await restoreState(cfg, now) : 'done';
    const cutoff = new Date(now);
    cutoff.setHours(hour, minute, 0, 0);
    return (sub) => {
      if (state === 'done' || !readsReloaded(sub, cfg, local)) return 'run';
      if (now < cutoff) return 'wait';
      if (new Date(sub.next_run_at) < cutoff) return 'skip'; // it was due before the deadline
      // due later in the day (later schedule, or Run now): wait for a restore in progress, not for a failed one
      return state === 'failed' ? 'skip' : 'wait';
    };
  };
}

module.exports = { createRestoreGate, RESTORE_MISSED, DEADLINE };
