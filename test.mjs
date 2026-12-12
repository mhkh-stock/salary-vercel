// Salary Reality Index (Vercel + Neon) tests — no Vercel/Neon account needed.
// 1) Handler flows against an in-memory store (same interface as Postgres).
// 2) The real Postgres store + real migration SQL against pg-mem.
// Run: npm test   (exit 0 = all pass)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHandler, statsFromRows } from './lib/core.mjs';
import { createPgStore } from './lib/store-pg.mjs';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const CODE = 'test-admin-code-1234';
let passed = 0; const failures = [];
function check(name, cond, extra) {
  if (cond) passed++;
  else failures.push(name + (extra !== undefined ? ' :: ' + JSON.stringify(extra) : ''));
}

function memoryStore() {
  let nextId = 1;
  const reports = [];
  const throttle = [];
  return {
    _reports: reports,
    async listReference() { return [{ id: 1, label: 'x', source: 's', date_label: '2026', monthly_pkr: 1 }]; },
    async matchingReports(f) {
      return reports.filter((r) => r.status === 'approved' && !r.is_example &&
        (!f.role || r.role === f.role) && (!f.city || r.city === f.city) &&
        (!f.exp || r.exp_band === f.exp) && (!f.work || r.work_type === f.work))
        .map((r) => ({ base: r.base_monthly_pkr, bonus: r.bonus_yearly_pkr }));
    },
    async companyRows() {
      return reports.filter((r) => r.status === 'approved' && !r.is_example && r.company.trim())
        .map((r) => ({ company: r.company, base: r.base_monthly_pkr }));
    },
    async insertReport(r) {
      const id = nextId++;
      reports.push({ id, role: r.role, city: r.city, exp_band: r.exp_band,
        base_monthly_pkr: r.base, bonus_yearly_pkr: r.bonus, work_type: r.work_type,
        company: r.company, status: 'pending', is_example: 0, created_at: new Date().toISOString() });
      return id;
    },
    async listReports(status, limit, offset) {
      const all = reports.filter((r) => status === 'all' || r.status === status)
        .slice().sort((a, b) => b.id - a.id);
      return { rows: all.slice(offset, offset + limit), total: all.length };
    },
    async getReportStatus(id) { const r = reports.find((x) => x.id === id); return r ? r.status : null; },
    async setReportStatus(id, status) { reports.find((x) => x.id === id).status = status; },
    async bulkRejectPending(ids) {
      let n = 0;
      for (const r of reports) if (ids.includes(r.id) && r.status === 'pending') { r.status = 'rejected'; n++; }
      return n;
    },
    async throttleCount(kind, hash, since) {
      return throttle.filter((t) => t.kind === kind && t.hash === hash && t.at > since).length;
    },
    async throttleGlobalCount(kind, since) {
      return throttle.filter((t) => t.kind === kind && t.at > since).length;
    },
    async throttleRecord(kind, hash, at) { throttle.push({ kind, hash, at }); },
    async throttlePrune(before) {
      for (let i = throttle.length - 1; i >= 0; i--) if (throttle[i].at <= before) throttle.splice(i, 1);
    },
  };
}

let ipN = 0;
function req(handler, method, p, body, headers) {
  const h = { 'x-nf-client-connection-ip': '10.1.0.' + (++ipN % 250 + 1), ...(headers || {}) };
  if (body !== undefined) h['Content-Type'] = 'application/json';
  return handler(new Request('https://example.test' + p, {
    method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined,
  }));
}
async function body(res) { return res.json(); }

async function handlerTests() {
  const store = memoryStore();
  const handler = createHandler({ store, env: { ADMIN_CODE: CODE } });
  const report = { role: 'Data Analyst', city: 'Islamabad', exp_band: '1–3',
    base_monthly_pkr: 70000, work_type: 'Local Pakistan' };

  let res = await req(handler, 'GET', '/health');
  check('health ok + admin configured', res.status === 200 && (await body(res)).admin_configured === true);
  res = await req(handler, 'GET', '/api/meta');
  const meta = await body(res);
  check('meta min_reports = 5', meta.min_reports_for_stats === 5, meta);
  check('security headers', res.headers.get('x-content-type-options') === 'nosniff' &&
    res.headers.get('x-frame-options') === 'DENY');

  // Validation
  res = await req(handler, 'POST', '/api/report', { ...report, role: 'Astronaut' });
  check('bad role 400', res.status === 400);
  res = await req(handler, 'GET', '/api/stats?role=Astronaut');
  check('bad filter 400', res.status === 400);

  // Submit 4, approve: still suppressed. 5th crosses the floor.
  const ids = [];
  for (const base of [50000, 60000, 70000, 80000]) {
    res = await req(handler, 'POST', '/api/report', { ...report, base_monthly_pkr: base });
    ids.push((await body(res)).id);
  }
  for (const id of ids) {
    res = await req(handler, 'POST', '/api/admin/approve', { code: CODE, id });
    check('approve ' + id, res.status === 200);
  }
  res = await req(handler, 'GET', '/api/stats?role=Data%20Analyst&city=Islamabad');
  let s = await body(res);
  check('4 approved: suppressed, count withheld, no median',
    s.suppressed === true && s.count === null && s.median === null && s.min === null && s.max === null, s);

  res = await req(handler, 'POST', '/api/report', { ...report, base_monthly_pkr: 90000 });
  const id5 = (await body(res)).id;
  await req(handler, 'POST', '/api/admin/approve', { code: CODE, id: id5 });
  res = await req(handler, 'GET', '/api/stats?role=Data%20Analyst&city=Islamabad');
  s = await body(res);
  check('5 approved: median 70000 p25 60000 p75 80000, min/max null',
    s.count === 5 && s.median === 70000 && s.p25 === 60000 && s.p75 === 80000 &&
    s.min === null && s.max === null, s);

  // Company floor at 5
  for (let i = 0; i < 4; i++) {
    res = await req(handler, 'POST', '/api/report',
      { role: 'Web Developer', city: 'Karachi', exp_band: '3–5', base_monthly_pkr: 100000,
        work_type: 'Local Pakistan', company: 'TestCo' });
    await req(handler, 'POST', '/api/admin/approve', { code: CODE, id: (await body(res)).id });
  }
  res = await req(handler, 'GET', '/api/companies');
  check('company hidden at 4', !(await body(res)).companies.some((c) => c.company === 'TestCo'));
  res = await req(handler, 'POST', '/api/report',
    { role: 'Web Developer', city: 'Karachi', exp_band: '3–5', base_monthly_pkr: 100000,
      work_type: 'Local Pakistan', company: 'TestCo' });
  await req(handler, 'POST', '/api/admin/approve', { code: CODE, id: (await body(res)).id });
  res = await req(handler, 'GET', '/api/companies');
  const co = (await body(res)).companies.find((c) => c.company === 'TestCo');
  check('company shown at 5 with median', !!co && co.count === 5 && co.median_base === 100000, co);

  // Admin gates
  res = await req(handler, 'GET', '/api/admin/reports?status=pending&code=' + CODE);
  check('query-string code rejected', res.status === 403);
  res = await req(handler, 'GET', '/api/admin/reports?status=pending', undefined,
    { Authorization: 'Bearer wrong' });
  check('wrong code 403', res.status === 403);
  res = await req(handler, 'GET', '/api/admin/reports?status=pending&page=1&per_page=2', undefined,
    { Authorization: 'Bearer ' + CODE });
  const page = await body(res);
  check('admin list paginates', res.status === 200 && page.per_page === 2 && page.total >= 0, page);

  // State machine
  res = await req(handler, 'POST', '/api/report', { ...report, base_monthly_pkr: 51000 });
  const pendId = (await body(res)).id;
  res = await req(handler, 'POST', '/api/admin/hide', { code: CODE, id: pendId });
  check('hide pending 409', res.status === 409);
  res = await req(handler, 'POST', '/api/admin/approve', { code: CODE, id: 999999 });
  check('approve unknown 404', res.status === 404);
  res = await req(handler, 'POST', '/api/admin/bulk-reject', { code: CODE, ids: [pendId] });
  check('bulk reject 1', res.status === 200 && (await body(res)).rejected === 1);

  // Submit throttle: same IP, 6th in an hour = 429
  let last;
  for (let i = 0; i < 6; i++) {
    last = await req(handler, 'POST', '/api/report', report,
      { 'x-nf-client-connection-ip': '203.0.113.7' });
  }
  check('6th submit same IP 429', last.status === 429, last.status);

  // Admin throttle: 10 failures lock that IP even with correct code
  for (let i = 0; i < 10; i++) {
    await req(handler, 'GET', '/api/admin/reports?status=pending', undefined,
      { Authorization: 'Bearer nope', 'x-nf-client-connection-ip': '198.51.100.9' });
  }
  res = await req(handler, 'GET', '/api/admin/reports?status=pending', undefined,
    { Authorization: 'Bearer ' + CODE, 'x-nf-client-connection-ip': '198.51.100.9' });
  check('admin lockout 429', res.status === 429, res.status);
  res = await req(handler, 'GET', '/api/admin/reports?status=pending', undefined,
    { Authorization: 'Bearer ' + CODE, 'x-nf-client-connection-ip': '198.51.100.10' });
  check('admin other IP ok', res.status === 200);

  // Oversize body
  res = await handler(new Request('https://example.test/api/report', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...report, company: 'x'.repeat(250000) }) }));
  check('oversize 413', res.status === 413, res.status);

  // Fail-closed: no ADMIN_CODE -> admin 503, public still works
  const noAdmin = createHandler({ store: memoryStore(), env: {} });
  res = await req(noAdmin, 'GET', '/api/admin/reports?status=pending', undefined,
    { Authorization: 'Bearer anything' });
  check('no ADMIN_CODE: admin 503 fail-closed', res.status === 503, res.status);
  res = await req(noAdmin, 'GET', '/api/meta');
  check('no ADMIN_CODE: public still works', res.status === 200);
  const shortAdmin = createHandler({ store: memoryStore(), env: { ADMIN_CODE: 'short' } });
  res = await req(shortAdmin, 'POST', '/api/admin/approve', { code: 'short', id: 1 });
  check('short ADMIN_CODE: admin 503', res.status === 503, res.status);

  // Pure stats edge: single report never leaks
  const one = statsFromRows([{ base: 123456, bonus: 0 }]);
  check('n=1 stats fully suppressed', one.suppressed && one.median === null && one.count === null, one);
}

async function pgTests() {
  const { newDb } = await import('pg-mem');
  const db = newDb();
  const pg = db.adapters.createPg();
  const pool = new pg.Pool();
  const migration = fs.readFileSync(
    path.join(DIR, 'db/migrations/20261211203400_init.sql'), 'utf8');
  await pool.query(migration);
  const store = createPgStore((t, p) => pool.query(t, p));

  const refs = await store.listReference();
  check('pg: 13 reference rows seeded', refs.length === 13, refs.length);
  check('pg: reference rows have source+date', refs.every((r) => r.source && r.date_label));
  const none = await store.matchingReports({});
  check('pg: EXAMPLE reports excluded from stats rows', none.length === 0, none.length);

  const id = await store.insertReport({ role: 'Data Analyst', city: 'Lahore', exp_band: '1–3',
    base: 80000, bonus: 0, work_type: 'Local Pakistan', company: 'PgCo' });
  check('pg: insert returns id', Number.isInteger(id) && id > 0, id);
  check('pg: status pending', await store.getReportStatus(id) === 'pending');
  await store.setReportStatus(id, 'approved');
  const rows = await store.matchingReports({ role: 'Data Analyst' });
  check('pg: approved row matches filter', rows.length === 1 && Number(rows[0].base) === 80000, rows);
  const noMatch = await store.matchingReports({ role: 'Accountant' });
  check('pg: filter excludes others', noMatch.length === 0);
  const list = await store.listReports('approved', 2, 0);
  check('pg: listReports total includes EXAMPLE+approved', list.total === 4 && list.rows.length === 2, list.total);
  const id2 = await store.insertReport({ role: 'Accountant', city: 'Quetta', exp_band: '5+',
    base: 50000, bonus: 0, work_type: 'Local Pakistan', company: '' });
  check('pg: bulk reject pending only', await store.bulkRejectPending([id2, id]) === 1);
  await store.throttleRecord('submit', 'hash1', Date.now());
  check('pg: throttle count', await store.throttleCount('submit', 'hash1', Date.now() - 1000) === 1);
  check('pg: throttle global count', await store.throttleGlobalCount('submit', Date.now() - 1000) === 1);
  await store.throttlePrune(Date.now() + 1000);
  check('pg: throttle prune', await store.throttleCount('submit', 'hash1', 0) === 0);
  await pool.end();
}

await handlerTests();
await pgTests();
console.log(`\n${passed} passed, ${failures.length} failed.`);
if (failures.length) { for (const f of failures) console.log(' - ' + f); process.exit(1); }
console.log('ALL TESTS PASS');
