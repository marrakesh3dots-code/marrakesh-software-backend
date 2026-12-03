import type { Request, Response } from 'express';
import { Customer, MessageLog, MessageTemplate } from '../models';
import { TEMPLATE_VARS } from '../constants/enums';
import { audit, diff } from '../services/audit';
import * as m from '../services/messages';
import { badRequest, notFound } from '../utils/errors';
import { contains, created, ok, paginate } from '../utils/http';
import { range } from '../utils/dates';

export async function segments(_req: Request, res: Response) {
  ok(res, Object.fromEntries(await Promise.all(m.SEGMENT_KEYS.map(async (k) => [k, await Customer.countDocuments(await m.segmentFilter(k))]))));
}
export async function segment(req: Request, res: Response) {
  const q = req.valid.query;
  const f: any = await m.segmentFilter(q.segment);
  if (q.q) f.name = contains(q.q);
  const r = await paginate(Customer, f, q, { sort: { lastVisitAt: -1 }, sortable: ['name', 'lastVisitAt', 'loyaltyBalance'], select: 'name code phone whatsapp tags lastVisitAt nextVisitDate visitCount loyaltyBalance birthday marketingConsent' });
  const last = await MessageLog.aggregate([{ $match: { customer: { $in: r.items.map((c: any) => c._id) } } }, { $sort: { createdAt: -1 } }, { $group: { _id: '$customer', at: { $first: '$createdAt' }, status: { $first: '$status' }, templateName: { $first: '$templateName' } } }]);
  ok(res, r.items.map((c: any) => ({ ...c, lastMessage: last.find((l) => String(l._id) === String(c._id)) ?? null })), 'OK', r.meta);
}
export const templates = async (_req: Request, res: Response) => ok(res, await MessageTemplate.find().sort({ name: 1 }).lean(), 'OK', { variables: TEMPLATE_VARS });
function checkVars(body: string) {
  const bad = [...body.matchAll(/\{\{\s*(\w*)\s*\}\}/g)].map((x) => x[1]).filter((v) => !(TEMPLATE_VARS as readonly string[]).includes(v));
  if (bad.length) throw badRequest(`Unknown variable: ${bad.join(', ')}`);
}
export async function createTemplate(req: Request, res: Response) {
  checkVars(req.valid.body.body);
  const t = await MessageTemplate.create(req.valid.body);
  await audit(req.user, { action: 'template.created', module: 'Retention', recordId: t._id, recordLabel: t.name, new: req.valid.body });
  created(res, t, 'Template added');
}
export async function updateTemplate(req: Request, res: Response) {
  checkVars(req.valid.body.body);
  const before = await MessageTemplate.findById(req.valid.params.id).lean();
  if (!before) throw notFound('Template');
  const after = await MessageTemplate.findByIdAndUpdate(before._id, req.valid.body, { returnDocument: 'after', runValidators: true }).lean();
  await audit(req.user, { action: 'template.updated', module: 'Retention', recordId: before._id, recordLabel: after.name, ...diff(before, after) });
  ok(res, after, 'Template saved');
}
export async function deleteTemplate(req: Request, res: Response) {
  const t = await MessageTemplate.findByIdAndDelete(req.valid.params.id).lean();
  if (!t) throw notFound('Template');
  await audit(req.user, { action: 'template.deleted', module: 'Retention', recordId: t._id, recordLabel: t.name, old: t });
  ok(res, {}, 'Template deleted. Past messages keep their text.');
}
export const prepare = async (req: Request, res: Response) => ok(res, await m.prepare(req.valid.body, req.user), req.valid.body.save ? 'Message prepared' : 'Preview');
export const setStatus = async (req: Request, res: Response) => ok(res, await m.setStatus(req.valid.params.id, req.valid.body.status, req.valid.body.note), 'Status recorded');
export async function messages(req: Request, res: Response) {
  const q = req.valid.query;
  const f: any = {};
  for (const k of ['customer', 'status']) if (q[k]) f[k] = q[k];
  if (q.from || q.to) { const r = range(q.from ?? '2020-01-01', q.to); f.createdAt = { $gte: r.from, $lt: r.to }; }
  if (q.q) f.$or = [{ templateName: contains(q.q) }, { body: contains(q.q) }];
  const r = await paginate(MessageLog, f, q, { populate: { path: 'customer', select: 'name code phone' } });
  ok(res, r.items, 'OK', r.meta);
}
