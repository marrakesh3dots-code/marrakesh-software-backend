import type { Request, Response } from 'express';
import { has } from '../middleware/auth';
import { audit } from '../services/audit';
import { dashboard } from '../services/dashboard';
import { inr, tablePdf } from '../services/pdf';
import { REPORTS, type Format } from '../services/reports';
import { getSettings } from '../services/settings';
import { forbidden, notFound } from '../utils/errors';
import { ok } from '../utils/http';
import { istDate, range, showDate } from '../utils/dates';
import { toCsv } from '../utils/csv';

export const getDashboard = async (req: Request, res: Response) => ok(res, await dashboard(range(req.valid.query.from, req.valid.query.to), req.user));

export function catalogue(req: Request, res: Response) {
  ok(res, [...REPORTS.values()].filter((d) => has(req.user, d.perm)).map(({ key, group, title }) => ({ key, group, title })));
}
async function run(req: Request) {
  const def = REPORTS.get(String(req.params.key));
  if (!def) throw notFound('Report');
  if (!has(req.user, def.perm)) throw forbidden();
  const r = range(req.valid.query.from ?? istDate().slice(0, 8) + '01', req.valid.query.to);
  const rep = await def.run(r);
  const { q, sort, order } = req.valid.query;
  if (q) { const n = q.toLowerCase(); rep.rows = rep.rows.filter((row) => Object.values(row).some((v) => String(v ?? '').toLowerCase().includes(n))); }
  if (sort && rep.columns.some((c) => c.key === sort)) rep.rows.sort((a, b) => { const x = a[sort]; const y = b[sort]; const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x ?? '').localeCompare(String(y ?? '')); return order === 'desc' ? -c : c; });
  return { def, r, rep };
}
export async function getReport(req: Request, res: Response) {
  const { def, r, rep } = await run(req);
  ok(res, { key: def.key, title: def.title, group: def.group, from: r.fromDate, to: r.toDate, ...rep });
}
const show = (v: any, f: Format) => {
  if (v === null || v === undefined || v === '') return '';
  if (f === 'money') return inr(v);
  if (f === 'percent') return `${v}%`;
  if (f === 'date') return showDate(v);
  return f === 'number' ? Number(v).toLocaleString('en-IN') : String(v);
};
export async function exportReport(req: Request, res: Response) {
  const { def, r, rep } = await run(req);
  const type = req.valid.query.type;
  await audit(req.user, { action: 'report.exported', module: 'Reports', recordId: def.key, recordLabel: def.title, new: { format: type, from: r.fromDate, to: r.toDate, rows: rep.rows.length } });
  const name = `${def.key}-${r.fromDate}-to-${r.toDate}`;
  if (type === 'pdf') {
    const s = await getSettings();
    const buf = await tablePdf({ title: `${s.salon.name}: ${def.title}`, subtitle: `${showDate(r.fromDate)} to ${showDate(r.toDate)}`, summary: rep.summary.map((x) => ({ label: x.label, value: show(x.value, x.format) })), columns: rep.columns.map((c) => ({ label: c.label, right: ['money', 'number', 'percent'].includes(c.format) })), rows: rep.rows.slice(0, 2000).map((row) => rep.columns.map((c) => show(row[c.key], c.format))) });
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${name}.pdf"` }).send(buf);
    return;
  }
  // Money stays numeric (rupees) so spreadsheets can add it up.
  const csv = toCsv(rep.columns.map((c) => (c.format === 'money' ? `${c.label} (INR)` : c.label)), rep.rows.map((row) => rep.columns.map((c) => (c.format === 'money' && typeof row[c.key] === 'number' ? row[c.key] / 100 : c.format === 'date' ? show(row[c.key], 'date') : typeof row[c.key] === 'string' && row[c.key].startsWith('+') ? ` ${row[c.key]}` : row[c.key]))));
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}.csv"` }).send(csv);
}
