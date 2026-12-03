import type { Request, Response } from 'express';
import { env } from '../config/env';
import { Customer, Invoice, LoyaltyTransaction, MessageLog, Payment, Refund } from '../models';
import { audit } from '../services/audit';
import * as billing from '../services/billing';
import * as loyalty from '../services/loyalty';
import { sendMail, mailEnabled } from '../services/mail';
import { invoicePdf, inr } from '../services/pdf';
import { badRequest, notFound } from '../utils/errors';
import { contains, created, ok, paginate } from '../utils/http';
import { range } from '../utils/dates';
import { waLink } from '../utils/phone';

const inRange = (q: any) => { if (!q.from && !q.to) return {}; const r = range(q.from ?? '2020-01-01', q.to); return { date: { $gte: r.from, $lt: r.to } }; };

export async function quote(req: Request, res: Response) {
  const { items, totals, points, redeem, earns } = await billing.resolve(req.valid.body, req.user, { strict: false });
  ok(res, { items, totals, points, redeem, earns });
}
export async function issue(req: Request, res: Response) {
  const r = await billing.issueInvoice(req.valid.body, req.user);
  ok(res, r.invoice, r.repeated ? 'Invoice was already created' : 'Invoice created', { repeated: r.repeated }, r.repeated ? 200 : 201);
}
export const saveDraft = async (req: Request, res: Response) => ok(res, await billing.saveDraft(req.valid.body, req.user), 'Draft saved');
export async function deleteDraft(req: Request, res: Response) { await billing.deleteDraft(req.valid.params.id, req.user); ok(res, {}, 'Draft deleted'); }

export async function listInvoices(req: Request, res: Response) {
  const q = req.valid.query;
  const f: any = { ...inRange(q) };
  for (const k of ['customer', 'status']) if (q[k]) f[k] = q[k];
  if (q.outstanding) { f.status = { $in: ['Issued', 'Partially Paid'] }; f.balance = { $gt: 0 }; }
  if (q.q) { const d = q.q.replace(/\D/g, ''); f.$or = [{ number: contains(q.q) }, { 'customerSnapshot.name': contains(q.q) }, ...(d.length >= 4 ? [{ 'customerSnapshot.phone': { $regex: d } }] : [])]; }
  const r = await paginate(Invoice, f, q, { sort: { date: -1 }, sortable: ['date', 'total', 'balance'], select: '-businessSnapshot -draftPayload -shareToken -idempotencyKey' });
  ok(res, r.items, 'OK', r.meta);
}
async function load(id: string) {
  const inv = await Invoice.findById(id).select('-shareToken -idempotencyKey').populate('visit', 'code appointment').populate('cancelledBy', 'name').lean();
  if (!inv) throw notFound('Invoice');
  const [payments, refunds] = await Promise.all([Payment.find({ invoice: id }).sort({ date: 1 }).select('-idempotencyKey').lean(), Refund.find({ invoice: id }).sort({ date: 1 }).select('-idempotencyKey').lean()]);
  return { inv, payments, refunds };
}
export async function getInvoice(req: Request, res: Response) {
  const { inv, payments, refunds } = await load(req.valid.params.id);
  ok(res, { ...inv, payments, refunds });
}
function sendPdf(res: Response, buf: Buffer, number: string, download: boolean) {
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${number.replace(/\W+/g, '-')}.pdf"`, 'Cache-Control': 'private, no-store' }).send(buf);
}
export async function pdf(req: Request, res: Response) {
  const { inv, payments, refunds } = await load(req.valid.params.id);
  if (inv.status === 'Draft') throw badRequest('Drafts have no invoice document');
  sendPdf(res, await invoicePdf(inv, payments, refunds), inv.number, req.query.download === '1');
}
/** Public, by unguessable expiring token. */
export async function publicPdf(req: Request, res: Response) {
  const token = String(req.params.token);
  const found = /^[\w-]{32}$/.test(token) ? await Invoice.findOne({ shareToken: token, shareExpires: { $gt: new Date() }, status: { $nin: ['Draft', 'Cancelled'] } }).select('_id').lean() : null;
  if (!found) throw notFound('Invoice');
  const { inv, payments, refunds } = await load(String(found._id));
  res.set('X-Robots-Tag', 'noindex');
  sendPdf(res, await invoicePdf(inv, payments, refunds), inv.number, false);
}
/** Prepares a WhatsApp message with the PDF link. Staff still press send themselves. */
export async function share(req: Request, res: Response) {
  const inv = await billing.shareLink(req.valid.params.id);
  const url = `${env.APP_URL.replace(/\/$/, '')}/api/v1/public/invoices/${inv.shareToken}`;
  const c = await Customer.findById(inv.customer).lean();
  const text = `Hello ${inv.customerSnapshot.name.split(' ')[0]}, thank you for visiting ${inv.businessSnapshot.name}.\nInvoice ${inv.number}\nTotal: ${inr(inv.total)}${inv.balance && inv.status !== 'Refunded' ? `\nBalance due: ${inr(inv.balance)}` : ''}\n${url}`;
  const phone = c?.whatsapp || inv.customerSnapshot.phone;
  const log = await MessageLog.create({ customer: inv.customer, invoice: inv._id, templateName: `Invoice ${inv.number}`, category: 'Service', phone, body: text, createdBy: req.user.id, username: req.user.name });
  ok(res, { url, text, whatsapp: waLink(phone, text), log: log._id }, 'Share link ready');
}
export async function email(req: Request, res: Response) {
  if (!mailEnabled()) throw badRequest('Email is not configured on this server', 'MAIL_OFF');
  const { inv, payments, refunds } = await load(req.valid.params.id);
  if (['Draft', 'Cancelled'].includes(inv.status)) throw badRequest('This invoice cannot be emailed');
  const sent = await sendMail({ to: req.valid.body.email, subject: `Invoice ${inv.number} from ${inv.businessSnapshot.name}`, text: `Hello ${inv.customerSnapshot.name},\n\nYour invoice ${inv.number} is attached. Total: ${inr(inv.total)}.\n\n${inv.businessSnapshot.name}`, attachments: [{ filename: `${inv.number.replace(/\W+/g, '-')}.pdf`, content: await invoicePdf(inv, payments, refunds) }] });
  if (!sent) throw badRequest('The email could not be sent', 'MAIL_FAILED');
  await audit(req.user, { action: 'invoice.emailed', module: 'Invoices', recordId: inv._id, recordLabel: inv.number, new: { to: req.valid.body.email } });
  ok(res, {}, 'Invoice emailed');
}
export const cancel = async (req: Request, res: Response) => ok(res, await billing.cancelInvoice(req.valid.params.id, req.valid.body.reason, req.user), 'Invoice cancelled');
export async function refund(req: Request, res: Response) {
  const r = await billing.refundInvoice(req.valid.params.id, req.valid.body, req.user);
  ok(res, r, r.repeated ? 'Refund was already recorded' : 'Refund recorded', {}, r.repeated ? 200 : 201);
}
export async function pay(req: Request, res: Response) {
  const r = await billing.recordPayment(req.valid.body, req.user);
  ok(res, r.invoice, r.repeated ? 'Payment was already recorded' : 'Payment recorded', { repeated: r.repeated }, r.repeated ? 200 : 201);
}
export async function listPayments(req: Request, res: Response) {
  const q = req.valid.query;
  const f: any = { ...inRange(q) };
  for (const k of ['customer', 'invoice', 'method']) if (q[k]) f[k] = q[k];
  if (q.q) f.$or = [{ number: contains(q.q) }, { reference: contains(q.q) }];
  const Model = q.type === 'refunds' ? Refund : Payment;
  const [r, totals] = await Promise.all([
    paginate(Model, f, q, { sort: { date: -1 }, sortable: ['date', 'amount'], select: '-idempotencyKey', populate: [{ path: 'customer', select: 'name code' }, { path: 'invoice', select: 'number status' }] }),
    // aggregate() does not cast ids the way find() does, so the filter is cast first.
    Model.aggregate([{ $match: Model.find(f).cast() as any }, { $group: { _id: '$method', amount: { $sum: '$amount' }, n: { $sum: 1 } } }]),
  ]);
  ok(res, r.items, 'OK', { ...r.meta, totals: totals.map((t) => ({ method: t._id, amount: t.amount, count: t.n })) });
}

// ---- Loyalty ----
export async function loyaltyList(req: Request, res: Response) {
  const q = req.valid.query;
  const f: any = {};
  if (q.customer) f.customer = q.customer;
  if (q.type) f.type = q.type;
  if (q.from || q.to) { const r = range(q.from ?? '2020-01-01', q.to); f.createdAt = { $gte: r.from, $lt: r.to }; }
  const r = await paginate(LoyaltyTransaction, f, q, { select: '-key', populate: [{ path: 'customer', select: 'name code' }, { path: 'invoice', select: 'number' }] });
  ok(res, r.items, 'OK', r.meta);
}
export async function loyaltySummary(req: Request, res: Response) {
  const c = req.query.customer;
  const match = typeof c === 'string' && /^[a-f\d]{24}$/i.test(c) ? { customer: (await Customer.findById(c).select('_id').lean())?._id } : {};
  const g = await LoyaltyTransaction.aggregate([{ $match: match }, { $group: { _id: '$type', p: { $sum: '$points' } } }]);
  const p = (t: string) => g.find((x) => x._id === t)?.p ?? 0;
  ok(res, { earned: p('Earned'), redeemed: -p('Redeemed'), expired: -p('Expired'), reversed: p('Reversed'), adjusted: p('Admin Adjustment'), outstanding: g.reduce((a, x) => a + x.p, 0) });
}
export async function loyaltyBalances(req: Request, res: Response) {
  const q = req.valid.query;
  const f: any = { status: 'Active', loyaltyBalance: { $ne: 0 } };
  if (q.q) f.$or = [{ name: contains(q.q) }, { code: contains(q.q) }];
  const r = await paginate(Customer, f, q, { sort: { loyaltyBalance: -1 }, select: 'name code phone loyaltyBalance visitCount lastVisitAt' });
  ok(res, r.items, 'OK', r.meta);
}
export const loyaltyAdjust = async (req: Request, res: Response) => created(res, await loyalty.adjust(req.valid.body, req.user), 'Points adjusted');
