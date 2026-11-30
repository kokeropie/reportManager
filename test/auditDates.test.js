'use strict';
process.env.TZ = 'Asia/Jakarta'; // the viewer's clock for this file (node runs each test file in its own process)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { createAuditService } = require('../src/audit/service');

// The browser module has no imports, so it can be loaded straight from its source.
const load = () => import('data:text/javascript,' + encodeURIComponent(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'dates.js'), 'utf8')));

test('a chosen day starts at local midnight, not UTC midnight', async () => {
  const { dayStart } = await load();
  assert.strictEqual(dayStart('2026-11-30'), '2026-11-29T17:00:00.000Z');
});

test('an empty or unreadable date box sends no filter', async () => {
  const { dayStart } = await load();
  assert.strictEqual(dayStart(''), '');
  assert.strictEqual(dayStart('not-a-date'), '');
});

test('From and To set to one day cover that whole local day, including the 06:00 scheduled runs', async () => {
  const { dayStart } = await load();
  const asked = [];
  const db = { one: async (sql, p) => { asked.push(p); return { n: 0 }; }, query: async () => [] };
  await createAuditService(db).list({ from: dayStart('2026-11-30'), to: dayStart('2026-11-30') });
  const { from, to } = asked[0];
  const included = (local) => { const t = new Date(local); return t >= from && t < to; }; // same comparison as the SQL
  assert.strictEqual(included('2026-11-30T00:00:00'), true);
  assert.strictEqual(included('2026-11-30T06:00:00'), true);
  assert.strictEqual(included('2026-11-30T23:59:59'), true);
  assert.strictEqual(included('2026-11-29T23:59:59'), false);
  assert.strictEqual(included('2026-12-01T00:00:00'), false);
});
