// Salary Reality Index — Vercel Function core.
// Pure handler factory: store + env are injected, so tests run the exact
// production logic against an in-memory store and pg-mem. The deployed
// function wires the Postgres store (lib/store-pg.mjs).
//
// Privacy rules (same as the fixed original app):
//  - No public statistic for fewer than 5 approved reports (median / p25 /
//    p75 / total / company median all suppressed, exact count withheld).
//  - Min/max are never published at any n.
//  - Company named only at >= 5 approved reports.
//  - Admin fails CLOSED when ADMIN_CODE is unset or under 16 chars: public
//    pages keep working, every admin endpoint returns 503. No default code.
//  - Submit + admin-code throttling is DB-backed (throttle_events), storing
//    only a salted HMAC hash of the IP, pruned after 24h.
import crypto from 'node:crypto';

export const ROLES = ['Software Engineer', 'Data Analyst', 'Web Developer', 'QA Engineer',
  'DevOps Engineer', 'UI/UX Designer', 'Digital Marketer', 'Accountant'];
export const CITIES = ['Lahore', 'Karachi', 'Islamabad', 'Rawalpindi', 'Faisalabad',
  'Peshawar', 'Multan', 'Hyderabad', 'Quetta', 'Remote (Pakistan)', 'Remote (International)'];
export const EXP_BANDS = ['0–1', '1–3', '3–5', '5+'];
export const WORK_TYPES = ['Local Pakistan', 'Remote International'];
export const MAX_BASE = 50000000;
export const MAX_BONUS = 600000000;
export const MIN_REPORTS_FOR_STATS = 5;
export const SUBMIT_LIMIT_PER_HOUR = 5;
export const ADMIN_FAIL_LIMIT = 10;
export const ADMIN_FAIL_GLOBAL_LIMIT = 100;
const MAX_BODY = 200000;
const ALLOWED_TRANSITIONS = {
  approved: ['pending', 'hidden', 'rejected'],
  rejected: ['pending', 'approved'],
  hidden: ['approved'],
};

function medianSorted(sorted) {
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]
    : Math.round(((sorted[mid - 1] + sorted[mid]) / 2) * 100) / 100;
}
function percentileSorted(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}
const round2 = (n) => Math.round(n * 100) / 100;

export function statsFromRows(rows) {
  if (rows.length === 0) {
    return { count: 0, count_label: '0', empty: true, suppressed: false, median: null,
      p25: null, p75: null, min: null, max: null, median_total_monthly: null,
      min_reports: MIN_REPORTS_FOR_STATS, sample_note: null };
  }
  if (rows.length < MIN_REPORTS_FOR_STATS) {
    return { count: null, count_label: 'fewer than ' + MIN_REPORTS_FOR_STATS,
      empty: false, suppressed: true, median: null, p25: null, p75: null,
      min: null, max: null, median_total_monthly: null,
      min_reports: MIN_REPORTS_FOR_STATS,
      sample_note: 'hidden until at least ' + MIN_REPORTS_FOR_STATS +
        ' approved reports match — small groups could identify a person' };
  }
  const bases = rows.map((r) => Number(r.base)).sort((a, b) => a - b);
  const totals = rows.map((r) => round2(Number(r.base) + Number(r.bonus) / 12)).sort((a, b) => a - b);
  return { count: rows.length, count_label: String(rows.length), empty: false,
    suppressed: false, median: medianSorted(bases),
    p25: percentileSorted(bases, 25), p75: percentileSorted(bases, 75),
    min: null, max: null, median_total_monthly: medianSorted(totals),
    min_reports: MIN_REPORTS_FOR_STATS,
    sample_note: rows.length < 10 ? 'small sample — treat with care' : null };
}

export function companiesFromRows(rows) {
  const byKey = new Map();
  for (const b of rows) {
    const key = String(b.company).trim().toLowerCase();
    if (!byKey.has(key)) byKey.set(key, { display: String(b.company).trim(), values: [] });
    byKey.get(key).values.push(Number(b.base));
  }
  return [...byKey.values()]
    .filter((g) => g.values.length >= MIN_REPORTS_FOR_STATS)
    .map((g) => {
      const sorted = g.values.sort((a, b) => a - b);
      return { company: g.display, count: sorted.length, median_base: medianSorted(sorted) };
    })
    .sort((a, b) => b.count - a.count);
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};
function json(status, obj, extraHeaders) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...SECURITY_HEADERS, ...(extraHeaders || {}) },
  });
}

export function createHandler({ store, env }) {
  const adminCode = env.ADMIN_CODE || '';
  const adminConfigured = adminCode.length >= 16;

  function clientIp(req) {
    // On Netlify, x-nf-client-connection-ip is set by the platform.
    const nf = req.headers.get('x-nf-client-connection-ip');
    if (nf) return nf.trim();
    const xff = req.headers.get('x-forwarded-for');
    if (xff) return xff.split(',')[0].trim();
    return 'unknown';
  }
  function ipHash(req) {
    const salt = env.THROTTLE_SALT || adminCode || 'unconfigured';
    return crypto.createHmac('sha256', salt).update(clientIp(req)).digest('hex');
  }
  function adminOk(code) {
    if (!adminConfigured || typeof code !== 'string' || !code) return false;
    const a = crypto.createHash('sha256').update(code).digest();
    const b = crypto.createHash('sha256').update(adminCode).digest();
    return crypto.timingSafeEqual(a, b);
  }
  // Returns a Response when the request must stop, else null.
  async function adminGate(req, code) {
    if (!adminConfigured) {
      return json(503, { error: 'admin is not configured on this deployment (ADMIN_CODE unset or too short)' });
    }
    const now = Date.now();
    const hash = ipHash(req);
    const fails = await store.throttleCount('admin_fail', hash, now - 15 * 60 * 1000);
    const globalFails = await store.throttleGlobalCount('admin_fail', now - 15 * 60 * 1000);
    if (fails >= ADMIN_FAIL_LIMIT || globalFails >= ADMIN_FAIL_GLOBAL_LIMIT) {
      return json(429, { error: 'too many failed admin attempts — try again in 15 minutes' },
        { 'Retry-After': '900' });
    }
    if (!adminOk(code)) {
      await store.throttleRecord('admin_fail', hash, now);
      await store.throttlePrune(now - 24 * 3600 * 1000);
      return json(403, { error: 'bad admin code' });
    }
    return null;
  }
  async function readJson(req) {
    const text = await req.text();
    if (text.length > MAX_BODY) return { error: json(413, { error: 'request body too large' }) };
    if (!text) return { body: {} };
    try { return { body: JSON.parse(text) }; }
    catch { return { error: json(400, { error: 'body must be JSON' }) }; }
  }

  return async function handler(req) {
    try {
      const url = new URL(req.url);
      const p = url.pathname;
      const method = req.method;

      if (p === '/health' && method === 'GET') {
        return json(200, { ok: true, service: 'salary-reality-index', admin_configured: adminConfigured });
      }
      if (p === '/api/meta' && method === 'GET') {
        return json(200, { roles: ROLES, cities: CITIES, exp_bands: EXP_BANDS,
          work_types: WORK_TYPES, max_base_monthly_pkr: MAX_BASE,
          max_bonus_yearly_pkr: MAX_BONUS, min_reports_for_stats: MIN_REPORTS_FOR_STATS,
          notice: 'Community medians come only from admin-approved reports and are shown only when at least ' +
            MIN_REPORTS_FOR_STATS + ' approved reports match. Published reference figures are other platforms\' data and are never mixed into community stats.' });
      }
      if (p === '/api/stats' && method === 'GET') {
        const f = { role: url.searchParams.get('role') || '', city: url.searchParams.get('city') || '',
          exp: url.searchParams.get('exp') || '', work: url.searchParams.get('work') || '' };
        if ((f.role && !ROLES.includes(f.role)) || (f.city && !CITIES.includes(f.city)) ||
            (f.exp && !EXP_BANDS.includes(f.exp)) || (f.work && !WORK_TYPES.includes(f.work))) {
          return json(400, { error: 'unknown filter value' });
        }
        const rows = await store.matchingReports(f);
        return json(200, { filters: f, ...statsFromRows(rows) });
      }
      if (p === '/api/reference' && method === 'GET') {
        return json(200, { rows: await store.listReference() });
      }
      if (p === '/api/companies' && method === 'GET') {
        const rows = await store.companyRows();
        return json(200, { companies: companiesFromRows(rows),
          rule: 'A company is named only when at least ' + MIN_REPORTS_FOR_STATS + ' approved reports name it; otherwise it is hidden.' });
      }
      if (p === '/api/report' && method === 'POST') {
        const { body, error } = await readJson(req);
        if (error) return error;
        const role = String(body.role || '').trim();
        const city = String(body.city || '').trim();
        const exp = String(body.exp_band || '').trim();
        const work = String(body.work_type || '').trim();
        const base = Number(body.base_monthly_pkr);
        const bonus = body.bonus_yearly_pkr === undefined || body.bonus_yearly_pkr === '' ? 0 : Number(body.bonus_yearly_pkr);
        const company = String(body.company || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 100);
        if (!ROLES.includes(role)) return json(400, { error: 'role must be one of the 8 listed roles' });
        if (!CITIES.includes(city)) return json(400, { error: 'city must be one of the listed cities' });
        if (!EXP_BANDS.includes(exp)) return json(400, { error: 'exp_band must be one of 0–1, 1–3, 3–5, 5+' });
        if (!WORK_TYPES.includes(work)) return json(400, { error: 'work_type must be Local Pakistan or Remote International' });
        if (!Number.isFinite(base) || base <= 0 || base >= MAX_BASE) {
          return json(400, { error: 'base_monthly_pkr must be a positive number under PKR 50,000,000/month' });
        }
        if (!Number.isFinite(bonus) || bonus < 0 || bonus >= MAX_BONUS) {
          return json(400, { error: 'bonus_yearly_pkr must be 0 or more and under PKR 600,000,000/year' });
        }
        const now = Date.now();
        const hash = ipHash(req);
        if (await store.throttleCount('submit', hash, now - 3600 * 1000) >= SUBMIT_LIMIT_PER_HOUR) {
          return json(429, { error: 'too many reports from this connection — please try again in an hour' },
            { 'Retry-After': '3600' });
        }
        const id = await store.insertReport({ role, city, exp_band: exp, base, bonus, work_type: work, company });
        await store.throttleRecord('submit', hash, now);
        await store.throttlePrune(now - 24 * 3600 * 1000);
        return json(200, { ok: true, id, status: 'pending',
          note: 'Your report is PENDING. It will appear in stats only after admin approval.' });
      }
      if (p === '/api/admin/reports' && method === 'GET') {
        if (url.searchParams.has('code')) {
          return json(403, { error: 'admin code must not be passed in the URL query string — use the Authorization header' });
        }
        const auth = req.headers.get('authorization') || '';
        const code = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
        const stop = await adminGate(req, code);
        if (stop) return stop;
        const status = url.searchParams.get('status') || 'pending';
        if (!['pending', 'approved', 'rejected', 'hidden', 'all'].includes(status)) {
          return json(400, { error: 'status must be pending, approved, rejected, hidden or all' });
        }
        const page = Number(url.searchParams.get('page') || '1');
        const perPage = Number(url.searchParams.get('per_page') || '20');
        if (!Number.isInteger(page) || page < 1 || !Number.isInteger(perPage) || perPage < 1 || perPage > 100) {
          return json(400, { error: 'page must be >= 1 and per_page must be 1–100' });
        }
        const { rows, total } = await store.listReports(status, perPage, (page - 1) * perPage);
        return json(200, { rows, page, per_page: perPage, total,
          total_pages: Math.max(1, Math.ceil(total / perPage)) });
      }
      if (p === '/api/admin/bulk-reject' && method === 'POST') {
        const { body, error } = await readJson(req);
        if (error) return error;
        const stop = await adminGate(req, body.code);
        if (stop) return stop;
        if (!Array.isArray(body.ids) || body.ids.length === 0 || body.ids.length > 100 ||
            !body.ids.every((x) => Number.isInteger(Number(x)))) {
          return json(400, { error: 'ids must be an array of 1-100 report ids' });
        }
        const rejected = await store.bulkRejectPending(body.ids.map(Number));
        return json(200, { ok: true, rejected });
      }
      const actionMatch = p.match(/^\/api\/admin\/(approve|reject|hide)$/);
      if (actionMatch && method === 'POST') {
        const newStatus = { approve: 'approved', reject: 'rejected', hide: 'hidden' }[actionMatch[1]];
        const { body, error } = await readJson(req);
        if (error) return error;
        const stop = await adminGate(req, body.code);
        if (stop) return stop;
        if (body.id === undefined) return json(400, { error: 'id required' });
        const id = Number(body.id);
        if (!Number.isFinite(id)) return json(400, { error: 'id must be a number' });
        const current = await store.getReportStatus(id);
        if (!current) return json(404, { error: 'report not found' });
        if (!ALLOWED_TRANSITIONS[newStatus].includes(current)) {
          return json(409, { error: `cannot move report from ${current} to ${newStatus}` });
        }
        await store.setReportStatus(id, newStatus);
        return json(200, { ok: true, status: newStatus });
      }
      return json(404, { error: 'not found' });
    } catch (e) {
      console.error(e);
      return json(500, { error: 'server error' });
    }
  };
}
