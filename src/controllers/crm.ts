import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env';
import { OPEN_LEAD_STATUSES } from '../constants/enums';
import { has } from '../middleware/auth';
import { Appointment, Customer, CustomerNote, Invoice, Lead, LeadActivity, Task, Visit } from '../models';
import { audit } from '../services/audit';
import * as customers from '../services/customers';
import * as leads from '../services/leads';
import { notifyUsers } from '../services/notifications';
import { AppError, forbidden, notFound, unauthorized } from '../utils/errors';
import { contains, created, ok, paginate } from '../utils/http';
import { DAY, fromIst, addDays, istDate, range, showDate } from '../utils/dates';
import { toCsv } from '../utils/csv';

// ---- Leads ----
const leadPop = [{ path: 'assignedTo', select: 'name' }, { path: 'customer', select: 'name code' }];

export async function listLeads(req: Request, res: Response) {
  const q = req.valid.query;
  const f: any = { archived: q.archived ?? false };
  for (const k of ['status', 'source', 'assignedTo', 'customer']) if (q[k]) f[k] = q[k];
  if (q.open) f.status = { $in: OPEN_LEAD_STATUSES };
  if (q.due) { f.status = { $in: OPEN_LEAD_STATUSES }; f.followUpDate = { $lte: istDate(), $gt: '' }; }
  if (q.from || q.to) { const r = range(q.from ?? '2020-01-01', q.to); f.createdAt = { $gte: r.from, $lt: r.to }; }
  if (q.q) { const d = q.q.replace(/\D/g, ''); f.$or = [{ name: contains(q.q) }, { code: contains(q.q) }, ...(d.length >= 3 ? [{ phone: { $regex: d } }] : [])]; }
  const r = await paginate(Lead, f, q, { populate: leadPop, sortable: ['createdAt', 'followUpDate', 'name', 'status'] });
  ok(res, r.items, 'OK', r.meta);
}
export async function leadSummary(_req: Request, res: Response) {
  const [by, due] = await Promise.all([
    Lead.aggregate([{ $match: { archived: false } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    Lead.countDocuments({ archived: false, status: { $in: OPEN_LEAD_STATUSES }, followUpDate: { $lte: istDate(), $gt: '' } }),
  ]);
  ok(res, { byStatus: Object.fromEntries(by.map((b) => [b._id, b.n])), due });
}
export async function getLead(req: Request, res: Response) {
  const lead = await Lead.findById(req.valid.params.id).populate(leadPop).populate('convertedInvoice', 'number total').lean();
  if (!lead) throw notFound('Lead');
  const [activities, appointments] = await Promise.all([
    LeadActivity.find({ lead: lead._id }).sort({ createdAt: -1 }).limit(100).lean(),
    Appointment.find({ lead: lead._id }).sort({ start: -1 }).select('code start status services.name').lean(),
  ]);
  ok(res, { ...lead, activities, appointments });
}
export async function createLead(req: Request, res: Response) {
  if (req.valid.body.assignedTo && !has(req.user, 'leads.assign')) throw forbidden('You cannot assign leads');
  created(res, await leads.createLead(req.valid.body, req.user), 'Lead created');
}
export async function updateLead(req: Request, res: Response) {
  const b = req.valid.body;
  if (b.assignedTo !== undefined && !has(req.user, 'leads.assign')) {
    const cur = await Lead.findById(req.valid.params.id).lean();
    if (String(cur?.assignedTo ?? '') !== String(b.assignedTo ?? '')) throw forbidden('You cannot assign leads');
  }
  ok(res, await leads.updateLead(req.valid.params.id, b, req.user), 'Lead saved');
}
export const contactLead = async (req: Request, res: Response) => ok(res, await leads.contactLead(req.valid.params.id, req.valid.body, req.user), 'Contact recorded');
export async function noteLead(req: Request, res: Response) {
  if (!(await Lead.exists({ _id: req.valid.params.id }))) throw notFound('Lead');
  created(res, await leads.logActivity(req.valid.params.id, 'note', req.valid.body.text, req.user), 'Note added');
}
export async function convertLead(req: Request, res: Response) {
  const r = await leads.convertLead(req.valid.params.id, req.user);
  ok(res, r, r.isNew ? 'Customer created' : 'Linked to existing customer');
}

// ---- Public enquiry ----
export function enquiryKey(req: Request, _res: Response, next: NextFunction) {
  if (!env.ENQUIRY_API_KEY) throw new AppError(503, 'Website enquiries are not configured', 'NOT_CONFIGURED');
  const given = crypto.createHash('sha256').update(req.get('x-api-key') ?? '').digest();
  const want = crypto.createHash('sha256').update(env.ENQUIRY_API_KEY).digest();
  if (!crypto.timingSafeEqual(given, want)) throw unauthorized('Invalid API key');
  next();
}
export async function enquiry(req: Request, res: Response) {
  const { spam: _spam, existingCustomer: _e, ...r } = await leads.receiveEnquiry(req.valid.body) as any;
  ok(res, r, 'Thank you. The salon will contact you shortly.', {}, 201);
}

// ---- Customers ----
export async function listCustomers(req: Request, res: Response) {
  const q = req.valid.query;
  const r = await paginate(Customer, customerFilter(q), q, { sortable: ['name', 'registeredAt', 'lastVisitAt', 'visitCount', 'loyaltyBalance'], sort: { registeredAt: -1 } });
  ok(res, r.items, 'OK', r.meta);
}
function customerFilter(q: any) {
  const f: any = { status: q.status ?? 'Active' };
  if (q.tag) f.tags = q.tag;
  if (q.consent) f.marketingConsent = q.consent;
  if (q.gender) f.gender = q.gender;
  if (q.hasPoints) f.loyaltyBalance = { $gt: 0 };
  if (q.inactiveDays) f.lastVisitAt = { $lt: new Date(Date.now() - q.inactiveDays * DAY) };
  if (q.registeredFrom || q.registeredTo) { f.registeredAt = {}; if (q.registeredFrom) f.registeredAt.$gte = fromIst(q.registeredFrom); if (q.registeredTo) f.registeredAt.$lt = fromIst(addDays(q.registeredTo, 1)); }
  if (q.q) Object.assign(f, customers.searchFilter(q.q));
  return f;
}
export async function searchCustomers(req: Request, res: Response) {
  const q = req.valid.query.q;
  const f = { status: 'Active', ...(q ? customers.searchFilter(q) : {}) };
  ok(res, await Customer.find(f).sort(q ? { name: 1 } : { updatedAt: -1 }).limit(10).select('name phone code tags loyaltyBalance visitCount lastVisitAt').lean());
}
export async function createCustomer(req: Request, res: Response) {
  created(res, await customers.createCustomer(req.valid.body, req.user), 'Customer added');
}
export async function getCustomer(req: Request, res: Response) {
  const c = await Customer.findById(req.valid.params.id).populate('mergedInto', 'name code').populate('createdBy', 'name').lean();
  if (!c) throw notFound('Customer');
  const s: any = await customers.stats(req.valid.params.id);
  if (!has(req.user, 'invoices.view')) { delete s.spent; delete s.averageBill; delete s.outstanding; }
  if (!has(req.user, 'loyalty.view')) delete s.points;
  ok(res, { ...c, stats: s });
}
export const updateCustomer = async (req: Request, res: Response) => ok(res, await customers.updateCustomer(req.valid.params.id, req.valid.body, req.user), 'Customer saved');
export const timeline = async (req: Request, res: Response) => ok(res, await customers.timeline(req.valid.params.id, req.user));
/** Services taken, with how often and when last. */
export async function customerServices(req: Request, res: Response) {
  const cid = (await Customer.findById(req.valid.params.id).select('_id').lean())?._id;
  if (!cid) throw notFound('Customer');
  ok(res, await Visit.aggregate([
    { $match: { customer: cid, status: 'Completed' } }, { $unwind: '$services' },
    { $sort: { date: -1 } },
    { $group: { _id: { s: '$services.service', v: '$services.variantName' }, name: { $first: '$services.name' }, variantName: { $first: '$services.variantName' }, times: { $sum: '$services.qty' }, last: { $max: '$date' }, staff: { $first: '$services.staff' } } },
    { $lookup: { from: 'staff', localField: 'staff', foreignField: '_id', as: 'st', pipeline: [{ $project: { name: 1 } }] } },
    { $project: { _id: 0, name: 1, variantName: 1, times: 1, last: 1, lastStaff: { $first: '$st.name' } } }, { $sort: { times: -1 } }, { $limit: 100 },
  ]));
}
export const duplicates = async (_req: Request, res: Response) => ok(res, await customers.duplicates());
export async function merge(req: Request, res: Response) {
  const { source, target, reason } = req.valid.body;
  ok(res, await customers.mergeCustomers(source, target, reason, req.user), 'Customers merged');
}
export async function notes(req: Request, res: Response) {
  ok(res, await CustomerNote.find({ customer: req.valid.params.id }).sort({ createdAt: -1 }).limit(200).lean());
}
export async function addNote(req: Request, res: Response) {
  if (!(await Customer.exists({ _id: req.valid.params.id }))) throw notFound('Customer');
  created(res, await CustomerNote.create({ customer: req.valid.params.id, text: req.valid.body.text, user: req.user.id, username: req.user.name }), 'Note added');
}
export async function exportCustomers(req: Request, res: Response) {
  const list = await Customer.find(customerFilter(req.valid.query)).sort({ name: 1 }).limit(50_000).lean();
  await audit(req.user, { action: 'customers.exported', module: 'Customers', new: { rows: list.length, filters: req.valid.query } });
  const money = new Map<string, number>();
  if (has(req.user, 'invoices.view')) for (const m of await Invoice.aggregate([{ $match: { status: { $in: ['Issued', 'Partially Paid', 'Paid', 'Refunded'] } } }, { $group: { _id: '$customer', v: { $sum: { $subtract: ['$amountPaid', '$amountRefunded'] } } } }])) money.set(String(m._id), m.v);
  const csv = toCsv(['Customer ID', 'Name', 'Mobile', 'WhatsApp', 'Email', 'Birthday', 'Gender', 'Address', 'Tags', 'Consent', 'Registered', 'Visits', 'Last visit', 'Points', 'Total spent (INR)'],
    list.map((c: any) => [c.code, c.name, ` ${c.phone}`, c.whatsapp ? ` ${c.whatsapp}` : '', c.email, c.birthday ? showDate(c.birthday) : '', c.gender, c.address, c.tags.join('; '), c.marketingConsent, showDate(c.registeredAt), c.visitCount, c.lastVisitAt ? showDate(c.lastVisitAt) : '', c.loyaltyBalance, money.has(String(c._id)) ? money.get(String(c._id))! / 100 : '']));
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="customers-${istDate()}.csv"` }).send(csv);
}

// ---- Follow-up tasks ----
export async function listTasks(req: Request, res: Response) {
  const q = req.valid.query;
  const f: any = {};
  for (const k of ['status', 'customer', 'assignedTo']) if (q[k]) f[k] = q[k];
  if (q.due) { f.status = 'Open'; f.dueDate = { $lte: istDate() }; }
  if (q.q) f.title = contains(q.q);
  const r = await paginate(Task, f, q, { sort: { dueDate: 1 }, populate: [{ path: 'customer', select: 'name phone code' }, { path: 'lead', select: 'name phone code' }, { path: 'assignedTo', select: 'name' }] });
  ok(res, r.items, 'OK', r.meta);
}
export async function createTask(req: Request, res: Response) {
  const t = await Task.create({ ...req.valid.body, createdBy: req.user.id });
  if (t.assignedTo && String(t.assignedTo) !== req.user.id) await notifyUsers([t.assignedTo], { type: 'task', title: 'A follow-up was assigned to you', body: t.title, link: '/retention?tab=follow-ups' });
  created(res, t, 'Follow-up scheduled');
}
export async function updateTask(req: Request, res: Response) {
  const b: any = { ...req.valid.body };
  if (b.status && b.status !== 'Open') Object.assign(b, { completedAt: new Date(), completedBy: req.user.id });
  const t = await Task.findByIdAndUpdate(req.valid.params.id, b, { returnDocument: 'after', runValidators: true }).lean();
  if (!t) throw notFound('Follow-up');
  ok(res, t, 'Follow-up saved');
}
