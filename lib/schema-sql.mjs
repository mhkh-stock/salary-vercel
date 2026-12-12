// GENERATED from db/migrations/ (20261211203400_init.sql) by scripts/gen-schema-sql.mjs.
// Do not hand-edit except seed guards noted below; regenerate after any
// migration change. DDL is idempotent (IF NOT EXISTS); SEED runs once,
// guarded by the _schema_seed marker in lib/db.mjs, and every insert also
// carries ON CONFLICT DO NOTHING / NOT EXISTS so a pre-migrated database
// is not duplicated.
export const DDL_SQL = `-- Salary Reality Index initial schema + seed.
-- Seed = 13 published reference figures (sourced, never mixed into stats)
-- + 3 EXAMPLE reports (is_example=1, excluded from every stat/list).
-- Zero real community reports are seeded.

CREATE TABLE IF NOT EXISTS reference_figures (
  id SERIAL PRIMARY KEY,
  label TEXT NOT NULL, source TEXT NOT NULL, date_label TEXT NOT NULL,
  sample_size TEXT NOT NULL DEFAULT '', counts_what TEXT NOT NULL,
  value_text TEXT NOT NULL, monthly_pkr DOUBLE PRECISION, note TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS reports (
  id SERIAL PRIMARY KEY,
  role TEXT NOT NULL, city TEXT NOT NULL, exp_band TEXT NOT NULL,
  base_monthly_pkr DOUBLE PRECISION NOT NULL, bonus_yearly_pkr DOUBLE PRECISION NOT NULL DEFAULT 0,
  work_type TEXT NOT NULL, company TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected','hidden')),
  is_example INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_reports_stats ON reports (status, is_example, role, city, exp_band, work_type);
-- Only a salted HMAC hash of the IP is stored here, never the raw IP.
CREATE TABLE IF NOT EXISTS throttle_events (
  id SERIAL PRIMARY KEY,
  kind TEXT NOT NULL, ip_hash TEXT NOT NULL, created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_throttle ON throttle_events (kind, ip_hash, created_at);`;

export const SEED_SQL = `INSERT INTO reference_figures (label, source, date_label, sample_size, counts_what, value_text, monthly_pkr, note) VALUES ('Software Engineer, Pakistan — median total compensation','Levels.fyi','2026-11-04','124 salaries','Total compensation (base + stock + bonus), outliers removed, updated daily','PKR 258,790/month (PKR 3.11M/year)',258790,'Skews to top companies; that is why it sits far above broader averages.') ON CONFLICT DO NOTHING;
INSERT INTO reference_figures (label, source, date_label, sample_size, counts_what, value_text, monthly_pkr, note) VALUES ('Software Engineer, Systems Limited — median total compensation','Levels.fyi','2026-11-04','','Total compensation (base + stock + bonus)','PKR 391,921/month (PKR 4.7M/year)',391921,'Single-company figure; not a market average.') ON CONFLICT DO NOTHING;
INSERT INTO reference_figures (label, source, date_label, sample_size, counts_what, value_text, monthly_pkr, note) VALUES ('Software Engineer, Rawalpindi — median total compensation','Levels.fyi','2026-11-04','9 salaries','Total compensation (base + stock + bonus)','PKR 195,009/month',195009,'Small sample — treat with care.') ON CONFLICT DO NOTHING;
INSERT INTO reference_figures (label, source, date_label, sample_size, counts_what, value_text, monthly_pkr, note) VALUES ('Software Engineer, Pakistan — average base salary','PayScale','2026','','Base salary only (average, not median)','Rs 965,218/year (about Rs 80,435/month)',80435,'Average, not median — a few high salaries pull it up.') ON CONFLICT DO NOTHING;
INSERT INTO reference_figures (label, source, date_label, sample_size, counts_what, value_text, monthly_pkr, note) VALUES ('Software Engineer, entry level (under 1 year) — average total compensation','PayScale','2026','73 salaries','Total compensation (average)','Rs 715,365/year (about Rs 59,614/month)',59614,'') ON CONFLICT DO NOTHING;
INSERT INTO reference_figures (label, source, date_label, sample_size, counts_what, value_text, monthly_pkr, note) VALUES ('Software Engineer, early career (1–4 years) — average total compensation','PayScale','2026','359 salaries','Total compensation (average)','Rs 1,041,918/year (about Rs 86,827/month)',86827,'') ON CONFLICT DO NOTHING;
INSERT INTO reference_figures (label, source, date_label, sample_size, counts_what, value_text, monthly_pkr, note) VALUES ('Entry Level Developer, Pakistan — average salary','Indeed Pakistan','Sep 2026','20 salaries (range Rs 41,514–177,981)','Base salary (average)','Rs 85,957/month',85957,'') ON CONFLICT DO NOTHING;
INSERT INTO reference_figures (label, source, date_label, sample_size, counts_what, value_text, monthly_pkr, note) VALUES ('Junior Developer, Pakistan — average salary','Indeed Pakistan','Sep 2026','','Base salary (average)','Rs 52,347/month',52347,'') ON CONFLICT DO NOTHING;
INSERT INTO reference_figures (label, source, date_label, sample_size, counts_what, value_text, monthly_pkr, note) VALUES ('Junior Data Analyst, Pakistan — average salary','Indeed Pakistan','Oct 2026','12 salaries (range Rs 38,872–102,083)','Base salary (average)','Rs 62,993/month',62993,'') ON CONFLICT DO NOTHING;
INSERT INTO reference_figures (label, source, date_label, sample_size, counts_what, value_text, monthly_pkr, note) VALUES ('Entry data analyst — guide range only','Guide ranges (blogs)','Nov 2026','','Rough range, not a measured median','PKR 50,000–80,000/month',NULL,'Range only — weaker evidence than a measured figure.') ON CONFLICT DO NOTHING;
INSERT INTO reference_figures (label, source, date_label, sample_size, counts_what, value_text, monthly_pkr, note) VALUES ('Junior data analyst — guide range only','Guide ranges (blogs)','Nov 2026','','Rough range, not a measured median','PKR 80,000–130,000/month',NULL,'Range only — weaker evidence than a measured figure.') ON CONFLICT DO NOTHING;
INSERT INTO reference_figures (label, source, date_label, sample_size, counts_what, value_text, monthly_pkr, note) VALUES ('Senior data analyst (5+ years) — guide range only','Guide ranges (blogs)','Nov 2026','','Rough range, not a measured median','PKR 200,000–350,000+/month',NULL,'Range only — weaker evidence than a measured figure.') ON CONFLICT DO NOTHING;
INSERT INTO reference_figures (label, source, date_label, sample_size, counts_what, value_text, monthly_pkr, note) VALUES ('Fresh developer at small houses — guide figure only','Guide ranges (blogs)','Nov 2026','','Rough figure, not a measured median','About PKR 50,000/month',50000,'Guide figure only — not measured data.') ON CONFLICT DO NOTHING;

INSERT INTO reports (role, city, exp_band, base_monthly_pkr, bonus_yearly_pkr, work_type, company, status, is_example) VALUES ('Software Engineer','Lahore','1–3',85000,0,'Local Pakistan','ExampleSoft','approved',1) ON CONFLICT DO NOTHING;
INSERT INTO reports (role, city, exp_band, base_monthly_pkr, bonus_yearly_pkr, work_type, company, status, is_example) VALUES ('Data Analyst','Karachi','0–1',60000,0,'Local Pakistan','ExampleData','approved',1) ON CONFLICT DO NOTHING;
INSERT INTO reports (role, city, exp_band, base_monthly_pkr, bonus_yearly_pkr, work_type, company, status, is_example) VALUES ('Web Developer','Remote (Pakistan)','3–5',120000,120000,'Local Pakistan','','approved',1) ON CONFLICT DO NOTHING;`;
