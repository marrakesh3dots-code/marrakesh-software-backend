import mongoose, { type ClientSession } from 'mongoose';
import { withTxn } from '../config/db';
import { SALE_STATUSES } from '../constants/enums';
import { Appointment, Customer, CustomerNote, Invoice, Lead, LoyaltyTransaction, MessageLog, Payment, Refund, Task, Visit } from '../models';
import type { Actor } from '../types';
import { conflict, notFound } from '../utils/errors';
import { contains, escapeRegex } from '../utils/http';
import { normalizePhone } from '../utils/phone';
import { has } from '../middleware/auth';
import { audit, diff } from './audit';
import { nextCode } from './sequence';

const live = { status: { $in: ['Active', 'Archived'] } };
export const findByPhone = (phone: string) => Customer.findOne({ phone, ...live });

export async function createCustomer(data: any, actor: Actor | null) {
  const existing = await findByPhone(data.phone).lean();
  if (existing) throw conflict(`${existing.name} already uses this mobile number`, 'CUSTOMER_EXISTS', { phone: ['Already registered'], existing: { _id: existing._id, name: existing.name, code: existing.code, status: existing.status } });
  const c = await Customer.create({
    ...data, code: await nextCode('customer', 'CUS'), birthdayMD: data.birthday ? data.birthday.slice(5) : undefined,
    consentUpdatedAt: data.marketingConsent && data.marketingConsent !== 'Unknown' ? new Date() : undefined, createdBy: actor?.id,
  });
  // An enquiry that arrived before registration belongs to this customer too.
  await Lead.updateMany({ phone: c.phone, customer: null }, { customer: c._id });
  await audit(actor, { action: 'customer.created', module: 'Customers', recordId: c._id, recordLabel: `${c.code} ${c.name}`, new: data });
  return c;
}

export async function updateCustomer(id: string, data: any, actor: Actor) {
  const before = await Customer.findOne({ _id: id, ...live }).lean();
  if (!before) throw notFound('Customer');
  const set: any = { ...data };
  if ('birthday' in data) set.birthdayMD = data.birthday ? data.birthday.slice(5) : null;
  if (data.marketingConsent && data.marketingConsent !== before.marketingConsent) set.consentUpdatedAt = new Date();
  const after = await Customer.findByIdAndUpdate(id, set, { returnDocument: 'after', runValidators: true }).lean();
  await audit(actor, { action: data.status === 'Archived' && before.status !== 'Archived' ? 'customer.archived' : 'customer.updated', module: 'Customers', recordId: id, recordLabel: `${after.code} ${after.name}`, ...diff(before, after) });
  return after;
}

/** Matches name, mobile digits or customer ID. */
export function searchFilter(q: string) {
  const digits = q.replace(/\D/g, '');
  const or: any[] = [{ name: contains(q) }, { code: { $regex: `^${escapeRegex(q)}`, $options: 'i' } }];
  if (digits.length >= 3) {
    const exact = normalizePhone(q);
    or.push(exact ? { phone: exact } : { phone: { $regex: digits } }, { whatsapp: { $regex: digits } });
  }
  return { $or: or };
}

export async function stats(id: string) {
  const [c, money, missed, next] = await Promise.all([
    Customer.findById(id).lean(),
    Invoice.aggregate([{ $match: { customer: toId(id), status: { $in: SALE_STATUSES } } }, { $group: { _id: null, spent: { $sum: { $subtract: ['$amountPaid', '$amountRefunded'] } }, billed: { $sum: '$total' }, bills: { $sum: 1 }, due: { $sum: { $cond: [{ $eq: ['$status', 'Refunded'] }, 0, '$balance'] } } } }]),
    Appointment.countDocuments({ customer: id, status: 'No Show' }),
    Appointment.findOne({ customer: id, status: { $in: ['Requested', 'Pending Confirmation', 'Confirmed', 'Rescheduled'] }, start: { $gte: new Date() } }).sort({ start: 1 }).select('code start date status').lean(),
  ]);
  const m = money[0] ?? { spent: 0, billed: 0, bills: 0, due: 0 };
  return { visits: c.visitCount, spent: m.spent, averageBill: m.bills ? Math.round(m.billed / m.bills) : 0, outstanding: m.due, lastVisit: c.lastVisitAt ?? null, nextAppointment: next, missed, points: c.loyaltyBalance };
}

const toId = (id: string) => new mongoose.Types.ObjectId(id);

/** Newest-first activity drawn from every connected module the viewer may see. */
export async function timeline(id: string, actor: Actor, limit = 60) {
  const c = await Customer.findById(id).lean();
  if (!c) throw notFound('Customer');
  const when = (perm: string, p: () => Promise<any[]>) => (has(actor, perm) ? p() : Promise.resolve([]));
  const recent = (m: any, f: any, sort: any) => m.find(f).sort(sort).limit(limit).lean();
  const [leads, appts, visits, invoices, payments, refunds, loyalty, messages, notes] = await Promise.all([
    when('leads.view', () => recent(Lead, { customer: id }, { createdAt: -1 })),
    when('appointments.view', () => recent(Appointment, { customer: id }, { createdAt: -1 })),
    when('visits.view', () => recent(Visit, { customer: id, status: 'Completed' }, { completedAt: -1 })),
    when('invoices.view', () => recent(Invoice, { customer: id, status: { $ne: 'Draft' } }, { date: -1 })),
    when('payments.view', () => recent(Payment, { customer: id }, { date: -1 })),
    when('payments.view', () => recent(Refund, { customer: id }, { date: -1 })),
    when('loyalty.view', () => recent(LoyaltyTransaction, { customer: id }, { createdAt: -1 })),
    when('retention.view', () => recent(MessageLog, { customer: id }, { createdAt: -1 })),
    recent(CustomerNote, { customer: id }, { createdAt: -1 }),
  ]);
  const ev = (type: string, at: Date, title: string, detail?: string, o: { amount?: number; status?: string; link?: string } = {}) => ({ type, at, title, detail, ...o });
  return [
    ev('registration', c.registeredAt, 'Customer registered', c.code),
    ...leads.map((l: any) => ev('lead', l.createdAt, `Enquiry from ${l.source}`, l.interestedService || l.message, { status: l.status, link: `/leads?id=${l._id}` })),
    ...appts.map((a: any) => ev('appointment', a.createdAt, `Appointment ${a.code}`, a.services.map((s: any) => s.name).join(', '), { status: a.status, link: `/appointments?id=${a._id}` })),
    ...visits.map((v: any) => ev('visit', v.completedAt ?? v.startedAt, 'Services completed', v.services.map((s: any) => s.name).join(', '), { link: `/visits?id=${v._id}` })),
    ...invoices.map((i: any) => ev('invoice', i.date, `Invoice ${i.number}`, i.items.map((x: any) => x.description).join(', '), { amount: i.total, status: i.status, link: `/invoices/${i._id}` })),
    ...payments.map((p: any) => ev('payment', p.date, `${p.method} payment`, p.number, { amount: p.amount, link: `/invoices/${p.invoice}` })),
    ...refunds.map((p: any) => ev('refund', p.date, `${p.method} refund`, p.reason, { amount: p.amount, link: `/invoices/${p.invoice}` })),
    ...loyalty.map((t: any) => ev('loyalty', t.createdAt, `Points ${t.type.toLowerCase()}`, `${t.points > 0 ? '+' : ''}${t.points} points`)),
    ...messages.map((m: any) => ev('message', m.createdAt, `WhatsApp: ${m.templateName || 'Message'}`, m.body, { status: m.status })),
    ...notes.map((n: any) => ev('note', n.createdAt, `Note by ${n.username}`, n.text)),
  ].sort((a, b) => +new Date(b.at) - +new Date(a.at)).slice(0, limit);
}

/** Recomputes counters from completed visits. */
export async function refreshVisits(customer: unknown, session?: ClientSession) {
  const done = await Visit.find({ customer, status: 'Completed' }).sort({ completedAt: -1 }).select('completedAt nextVisitDate').session(session ?? null).lean();
  const c = await Customer.findById(customer).session(session ?? null);
  if (!c) return;
  c.visitCount = done.length;
  c.lastVisitAt = done[0]?.completedAt ?? undefined;
  if (done[0]?.nextVisitDate) c.nextVisitDate = done[0].nextVisitDate;
  const drop = new Set(['Inactive']);
  if (done.length >= 2) { drop.add('New'); if (!c.tags.includes('Regular')) c.tags.push('Regular'); }
  if (done.length) c.tags = c.tags.filter((t: string) => !drop.has(t));
  await c.save({ session });
}

/** Possible duplicates: a shared email, a shared WhatsApp number, or the same name. */
export async function duplicates() {
  const list = await Customer.find({ status: 'Active' }).select('name phone whatsapp email code').lean();
  const groups = new Map<string, Set<string>>();
  const add = (k: string, id: unknown) => { if (!groups.has(k)) groups.set(k, new Set()); groups.get(k)!.add(String(id)); };
  for (const c of list) {
    if (c.email) add(`Same email: ${c.email}`, c._id);
    add(`Same number: ${c.phone}`, c._id);
    if (c.whatsapp && c.whatsapp !== c.phone) add(`Same number: ${c.whatsapp}`, c._id);
    add(`Same name: ${c.name.trim().toLowerCase().replace(/\s+/g, ' ')}`, c._id);
  }
  const byId = new Map(list.map((c: any) => [String(c._id), c]));
  return [...groups].filter(([, s]) => s.size > 1).slice(0, 50).map(([reason, s]) => ({ reason, customers: [...s].map((i) => byId.get(i)) }));
}

/**
 * Moves every record from source to target, then marks source as merged.
 * Ledger rows change owner only, through the native driver; amounts and points are untouched.
 */
export async function mergeCustomers(sourceId: string, targetId: string, reason: string, actor: Actor) {
  return withTxn(async (session) => {
    // Operations in one transaction must not run in parallel.
    const source = await Customer.findById(sourceId).session(session);
    const target = await Customer.findById(targetId).session(session);
    if (!source || !target || source.status === 'Merged' || target.status === 'Merged') throw notFound('Customer');
    for (const m of [Lead, Appointment, Visit, Invoice, Payment, Refund, LoyaltyTransaction, MessageLog, Task, CustomerNote]) {
      await m.collection.updateMany({ customer: source._id }, { $set: { customer: target._id } }, { session });
    }
    target.loyaltyBalance += source.loyaltyBalance;
    target.tags = [...new Set([...target.tags, ...source.tags.filter((t: string) => t !== 'New')])];
    for (const f of ['email', 'birthday', 'birthdayMD', 'address', 'gender', 'whatsapp']) if (!target[f] && source[f]) target[f] = source[f];
    if (!target.whatsapp && source.phone !== target.phone) target.notes = [target.notes, `Other number: ${source.phone}`].filter(Boolean).join('\n');
    if (source.registeredAt < target.registeredAt) target.registeredAt = source.registeredAt;
    // Opting out on either record wins.
    if (source.marketingConsent === 'Opted Out') target.marketingConsent = 'Opted Out';
    Object.assign(source, { status: 'Merged', mergedInto: target._id, loyaltyBalance: 0 });
    await source.save({ session });
    await target.save({ session });
    await refreshVisits(target._id, session);
    await audit(actor, { action: 'customer.merged', module: 'Customers', recordId: target._id, recordLabel: `${source.code} into ${target.code}`, old: { source: source.toObject() }, new: { target: target.code }, reason }, session);
    return target;
  });
}
