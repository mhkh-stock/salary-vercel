// Postgres store for Salary Reality Index (Netlify Database).
// Every query is parameterised. `query(text, params)` must resolve to
// { rows } — pg Pool and Neon Pool both satisfy this.
export function createPgStore(query) {
  return {
    async listReference() {
      const { rows } = await query('SELECT * FROM reference_figures ORDER BY id');
      return rows.map((r) => ({ ...r, monthly_pkr: r.monthly_pkr === null ? null : Number(r.monthly_pkr) }));
    },
    async matchingReports(filters) {
      const conds = ["status = 'approved'", 'is_example = 0'];
      const params = [];
      for (const [key, col] of [['role', 'role'], ['city', 'city'], ['exp', 'exp_band'], ['work', 'work_type']]) {
        if (filters[key]) { params.push(filters[key]); conds.push(col + ' = $' + params.length); }
      }
      const { rows } = await query(
        `SELECT base_monthly_pkr AS base, bonus_yearly_pkr AS bonus FROM reports
         WHERE ${conds.join(' AND ')} ORDER BY base_monthly_pkr ASC`, params);
      return rows;
    },
    async companyRows() {
      const { rows } = await query(
        `SELECT company, base_monthly_pkr AS base FROM reports
         WHERE status = 'approved' AND is_example = 0 AND TRIM(company) <> ''`);
      return rows;
    },
    async insertReport(r) {
      const { rows } = await query(
        `INSERT INTO reports (role, city, exp_band, base_monthly_pkr, bonus_yearly_pkr, work_type, company, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'pending') RETURNING id`,
        [r.role, r.city, r.exp_band, r.base, r.bonus, r.work_type, r.company]);
      return Number(rows[0].id);
    },
    async listReports(status, limit, offset) {
      const where = status === 'all' ? '' : 'WHERE status = $1';
      const params = status === 'all' ? [] : [status];
      const count = await query(`SELECT COUNT(*)::int AS c FROM reports ${where}`, params);
      const { rows } = await query(
        `SELECT * FROM reports ${where} ORDER BY created_at DESC, id DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset]);
      return {
        total: count.rows[0].c,
        rows: rows.map((r) => ({
          ...r,
          base_monthly_pkr: Number(r.base_monthly_pkr),
          bonus_yearly_pkr: Number(r.bonus_yearly_pkr),
          is_example: Number(r.is_example),
          created_at: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
        })),
      };
    },
    async getReportStatus(id) {
      const { rows } = await query('SELECT status FROM reports WHERE id = $1', [id]);
      return rows.length ? rows[0].status : null;
    },
    async setReportStatus(id, status) {
      await query('UPDATE reports SET status = $1 WHERE id = $2', [status, id]);
    },
    async bulkRejectPending(ids) {
      // ids are validated integers in core; placeholders keep this parameterised.
      const placeholders = ids.map((_, i) => '$' + (i + 1)).join(',');
      const { rows } = await query(
        `UPDATE reports SET status = 'rejected' WHERE id IN (${placeholders}) AND status = 'pending'
         RETURNING id`, ids);
      return rows.length;
    },
    async throttleCount(kind, hash, sinceMs) {
      const { rows } = await query(
        'SELECT COUNT(*)::int AS c FROM throttle_events WHERE kind = $1 AND ip_hash = $2 AND created_at > $3',
        [kind, hash, sinceMs]);
      return rows[0].c;
    },
    async throttleGlobalCount(kind, sinceMs) {
      const { rows } = await query(
        'SELECT COUNT(*)::int AS c FROM throttle_events WHERE kind = $1 AND created_at > $2',
        [kind, sinceMs]);
      return rows[0].c;
    },
    async throttleRecord(kind, hash, nowMs) {
      await query('INSERT INTO throttle_events(kind, ip_hash, created_at) VALUES($1,$2,$3)',
        [kind, hash, nowMs]);
    },
    async throttlePrune(beforeMs) {
      await query('DELETE FROM throttle_events WHERE created_at <= $1', [beforeMs]);
    },
  };
}
