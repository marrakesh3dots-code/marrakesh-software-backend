import crypto from 'node:crypto';
import type { ClientSession } from 'mongoose';
import { withTxn } from '../config/db';
import { Appointment, Category, Customer, Invoice, Payment, Refund, Service, Staff, TaxConfig, Visit } from '../models';
import { has } from '../middleware/auth';
import type { Actor } from '../types';
import { badRequest, conflict, fieldError, forbidden, notFound } from '../utils/errors';
import { financialYear, istDate } from '../utils/dates';
import { audit } from './audit';
import { calculate, percentOf, type TaxRule } from './calc';
import { markConverted } from './leads';
import { award, expireFor, expiry, post, redemption } from './loyalty';
import { effectivePrice } from './pricing';
import { ensureCounter, nextCode, nextInTxn } from './sequence';
import { getSettings, type Settings } from './settings';
import { completeVisit, openVisit } from './visits';
import { logger } from '../config/logger';

/** The tax rule in force on a date: the latest effective rate not after it. */
export function taxOn(t: any, date: string): TaxRule | null {
  if (!t || !t.active) return null;
  const r = [...t.rates].filter((x: any) => x.effectiveFrom <= date).sort((a: any, b: any) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0];
  return r ? { name: t.name, sac: t.sac || undefined, rate: r.rate, inclusive: t.inclusive } : null;
}

/** Resolves a bill from catalogue data. Prices, taxes, discounts and points never come from the browser. */
export async function resolve(input: any, actor: Actor, opts: { strict: boolean }) {
  const s: Settings = await getSettings();
  const today = istDate();
  const [services, categories, staff, taxes, customer] = await Promise.all([
    Service.find({ _id: { $in: input.items.map((i: any) => i.service) } }).lean(), Category.find().lean(), Staff.find({ _id: { $in: input.items.map((i: any) => i.staff).filter(Boolean) } }).lean(),
    s.tax.enabled ? TaxConfig.find({ active: true }).lean() : [], input.customer ? Customer.findOne({ _id: input.customer, status: 'Active' }).lean() : null,
  ]);
  if (opts.strict && !customer) throw fieldError('customer', 'Choose an active customer');
  let anyDiscount = false;
  const items = input.items.map((i: any, n: number) => {
    const svc: any = services.find((x: any) => String(x._id) === i.service);
    if (!svc || (!svc.active && opts.strict)) throw fieldError(`items.${n}.service`, 'This service is not available');
    const variant = i.variant ? svc.variants.find((v: any) => String(v._id) === i.variant) : undefined;
    if (i.variant && !variant) throw fieldError(`items.${n}.variant`, 'This variation is not available');
    const list = effectivePrice(svc, variant, today);
    let unit = list;
    if (i.price !== null && i.price !== undefined && i.price !== list) {
      if (!has(actor, 'billing.price_override')) throw forbidden(list === null ? `${svc.name} has no price yet. Ask an administrator to set it.` : 'You cannot change service prices');
      if (opts.strict && !i.overrideReason) throw fieldError(`items.${n}.overrideReason`, `Enter why the price of ${svc.name} was set by hand`);
      unit = i.price;
    }
    if (unit === null) {
      if (opts.strict) throw fieldError(`items.${n}.price`, `${svc.name} has no price yet`);
      unit = 0;
    }
    const st: any = i.staff ? staff.find((x: any) => String(x._id) === i.staff) : null;
    if (opts.strict) {
      if (!st) throw fieldError(`items.${n}.staff`, `Choose who performed ${svc.name}`);
      if (st.status === 'Inactive') throw fieldError(`items.${n}.staff`, `${st.name} is inactive`);
      if (!st.allServices && !st.services.some((x: any) => String(x) === String(svc._id))) throw fieldError(`items.${n}.staff`, `${st.name} is not assigned to ${svc.name}`);
    }
    const gross = unit * i.qty;
    if (i.discountType === 'percent' && i.discountValue > 100) throw fieldError(`items.${n}.discountValue`, 'Discount cannot exceed 100%');
    const discount = i.discountType === 'percent' ? percentOf(gross, i.discountValue) : Math.round(i.discountValue);
    if (discount > gross) throw fieldError(`items.${n}.discountValue`, 'Discount is more than the price');
    if (discount) anyDiscount = true;
    const tax = taxOn(taxes.find((t: any) => String(t._id) === String(svc.tax ?? s.tax.defaultTax ?? '')), today);
    return {
      service: svc._id, variant: variant?._id, category: svc.category, categoryName: categories.find((c: any) => String(c._id) === String(svc.category))?.name, description: svc.name, variantName: variant?.name,
      staff: st?._id, staffName: st?.name, qty: i.qty, listPrice: list, unitPrice: unit, overrideReason: unit !== list ? i.overrideReason : undefined, discount, tax, loyaltyPoints: svc.loyaltyPoints * i.qty,
    };
  });
  const afterItems = items.reduce((a: number, i: any) => a + i.unitPrice * i.qty - i.discount, 0);
  const subtotal = items.reduce((a: number, i: any) => a + i.unitPrice * i.qty, 0);
  if (input.discountType === 'percent' && input.discountValue > 100) throw fieldError('discountValue', 'Discount cannot exceed 100%');
  const billDiscount = input.discountType === 'percent' ? percentOf(afterItems, input.discountValue) : Math.round(input.discountValue ?? 0);
  if (billDiscount > afterItems) throw fieldError('discountValue', 'Discount is more than the bill');
  if (billDiscount) anyDiscount = true;
  if (anyDiscount) {
    if (!has(actor, 'billing.discount') && !has(actor, 'billing.discount_unlimited')) throw forbidden('You cannot apply discounts');
    const off = subtotal - afterItems + billDiscount;
    if (!has(actor, 'billing.discount_unlimited') && off * 100 > subtotal * s.invoice.maxDiscountPercent) throw fieldError('discountValue', `Discounts above ${s.invoice.maxDiscountPercent}% need a manager`);
    if (opts.strict && !input.discountReason) throw fieldError('discountReason', 'Enter a reason for the discount');
  }
  const available = afterItems - billDiscount;
  const allowed = redemption(s.loyalty, customer, available);
  const points = input.redeemPoints ?? 0;
  if (points > 0) {
    if (points > allowed.max) throw fieldError('redeemPoints', allowed.reason ?? `At most ${allowed.max} points can be used on this bill`);
    if (points < s.loyalty.minRedeem) throw fieldError('redeemPoints', `Minimum redemption is ${s.loyalty.minRedeem} points`);
  }
  const calc = calculate({ lines: items, billDiscount, loyaltyDiscount: points * s.loyalty.pointValue, presentation: s.tax.presentation, roundToRupee: s.invoice.roundToRupee });
  const rows = items.map(({ tax, ...i }: any, n: number) => { const { tax: amt, ...c } = calc.lines[n]; return { ...i, ...c, tax: amt, taxSnapshot: tax ?? undefined }; });
  const { lines: _l, ...totals } = calc;
  return { settings: s, customer, items: rows, totals, points, redeem: { ...allowed, pointValue: s.loyalty.pointValue, balance: customer?.loyaltyBalance ?? 0 }, earns: s.loyalty.enabled ? items.reduce((a: number, i: any) => a + i.loyaltyPoints, 0) : 0 };
}

const business = (s: Settings) => ({
  name: s.salon.name, logo: s.salon.logo, address: s.salon.address, phone: s.salon.phone, email: s.salon.email, website: s.salon.website, footer: s.invoice.footer, thankYou: s.invoice.thankYou, paymentDetails: s.invoice.paymentDetails,
  gstin: s.tax.enabled ? s.tax.registrationNumber : '', legalName: s.tax.legalName, state: s.tax.state, showBreakup: s.tax.showBreakup,
});
const counters = (s: Settings, now = new Date()) => ({ invoice: `invoice:${s.invoice.prefix}:${financialYear(now)}`, payment: 'payment', refund: 'refund' });
const pad = (n: number, d = 6) => String(n).padStart(d, '0');

/** Adds payment records and updates the invoice from them, within the caller's transaction. */
async function addPayments(invoiceId: unknown, splits: any[], key: string, actor: Actor, session: ClientSession) {
  const inv = await Invoice.findById(invoiceId).session(session);
  if (!['Issued', 'Partially Paid'].includes(inv.status)) throw conflict(`This invoice is ${inv.status.toLowerCase()}`);
  const sum = splits.reduce((a, p) => a + p.amount, 0);
  if (sum > inv.balance) throw fieldError('payments', 'Payment is more than the amount due');
  for (const [i, p] of splits.entries()) {
    const number = `PAY-${pad(await nextInTxn('payment', session))}`;
    const [doc] = await Payment.create([{ number, invoice: inv._id, customer: inv.customer, amount: p.amount, method: p.method, reference: p.reference, idempotencyKey: `${key}:${i}`, createdBy: actor.id, createdByName: actor.name }], { session });
    await audit(actor, { action: 'payment.recorded', module: 'Payments', recordId: doc._id, recordLabel: `${number} for ${inv.number}`, new: { amount: p.amount, method: p.method } }, session);
  }
  inv.amountPaid += sum;
  inv.balance = inv.total - inv.amountPaid;
  await settle(inv, actor, session);
  return inv;
}

/** Derives status from recorded money, and awards points when the bill becomes fully paid. */
async function settle(inv: any, actor: Actor, session: ClientSession) {
  inv.status = inv.balance === 0 ? 'Paid' : inv.amountPaid > 0 ? 'Partially Paid' : 'Issued';
  if (inv.status === 'Paid') inv.pointsEarned += await award(inv, actor, session);
  await inv.save({ session });
  if (inv.visit) await Visit.updateOne({ _id: inv.visit, invoice: inv._id }, { paymentStatus: inv.status, pointsEarned: inv.pointsEarned }, { session });
}

async function afterPaid(inv: any) {
  if (inv.status !== 'Paid') return;
  try {
    const visit = inv.visit ? await Visit.findById(inv.visit).select('appointment').lean() : null;
    const appt = visit?.appointment ? await Appointment.findById(visit.appointment).select('lead').lean() : null;
    await markConverted(inv, appt?.lead);
  } catch (err) { logger.error({ err, invoice: inv.number }, 'Lead conversion update failed'); }
}

const isDup = (e: any, key: string) => e?.code === 11000 && JSON.stringify(e.keyPattern ?? {}).includes(key);

export async function issueInvoice(input: any, actor: Actor) {
  const repeat = async () => {
    const i = await Invoice.findOne({ idempotencyKey: input.idempotencyKey });
    if (i && String(i.createdBy) !== actor.id) throw conflict('This request key was already used');
    return i;
  };
  const done = await repeat();
  if (done) return { invoice: done, repeated: true };
  if (input.payments.length && !has(actor, 'payments.record')) throw forbidden('You cannot record payments');
  if (input.redeemPoints > 0) await expireFor(input.customer); // never spend points that have lapsed
  const r = await resolve(input, actor, { strict: true });
  const s = r.settings;
  const keys = counters(s);
  await Promise.all(Object.values(keys).map(ensureCounter));
  const visitCode = await nextCode('visit', 'VIS');
  try {
    const invoice = await withTxn(async (session) => {
      const now = new Date();
      // Serialises bills for one customer, so two tills cannot open two visits or spend the same points.
      await Customer.updateOne({ _id: r.customer._id }, { $set: { updatedAt: now } }, { session });
      let visit: any = null;
      if (input.visit) {
        visit = await Visit.findById(input.visit).session(session);
        if (!visit || String(visit.customer) !== String(r.customer._id)) throw notFound('Visit');
        if (visit.status === 'Cancelled') throw conflict('This visit was cancelled');
        if (visit.invoice) throw conflict('This visit has already been billed', 'VISIT_BILLED');
      } else if (!input.newVisit) {
        const open = await openVisit(r.customer._id, session);
        if (open) throw conflict(`${r.customer.name} has an open visit today (${open.code}). Bill that visit instead.`, 'VISIT_OPEN', { visit: open._id, code: open.code });
      }
      const billed = r.items.map((i: any) => ({ service: i.service, variant: i.variant, name: i.description, variantName: i.variantName, staff: i.staff, qty: i.qty, price: i.unitPrice, ...(input.completeVisit ? {} : { status: 'Pending' }) }));
      if (!visit) [visit] = await Visit.create([{ code: visitCode, customer: r.customer._id, date: istDate(now), services: billed, createdBy: actor.id }], { session });
      else {
        const prev = [...visit.services];
        visit.services = billed.map((b: any) => { const k = prev.findIndex((p: any) => String(p.service) === String(b.service)); const p = k >= 0 ? prev.splice(k, 1)[0] : null; return { ...b, duration: p?.duration, status: p?.status ?? 'Pending', startedAt: p?.startedAt, completedAt: p?.completedAt }; });
      }
      const seq = await nextInTxn(keys.invoice, session);
      const number = `${s.invoice.prefix}/${financialYear(now)}/${pad(seq, s.invoice.digits)}`;
      const c = r.customer;
      const [inv] = await Invoice.create([{
        number, date: now, customer: c._id, customerSnapshot: { name: c.name, phone: c.phone, email: c.email, address: c.address, code: c.code }, businessSnapshot: business(s), visit: visit._id, activeVisit: visit._id,
        items: r.items, ...r.totals, discountReason: input.discountReason, pointsRedeemed: r.points, taxPresentation: s.tax.presentation, balance: r.totals.total, notes: input.notes, status: 'Issued',
        idempotencyKey: input.idempotencyKey, createdBy: actor.id, createdByName: actor.name,
      }], { session });
      if (r.points) await post({ customer: c._id, type: 'Redeemed', points: -r.points, key: `redeem:${inv._id}`, invoice: inv._id }, actor, session);
      if (input.nextVisitDate) { visit.nextVisitDate = input.nextVisitDate; await Customer.updateOne({ _id: c._id }, { nextVisitDate: input.nextVisitDate }, { session }); }
      Object.assign(visit, { invoice: inv._id, billAmount: inv.total, paymentStatus: 'Issued', pointsRedeemed: r.points });
      await visit.save({ session });
      if (input.completeVisit) await completeVisit(visit._id, actor, session);
      await audit(actor, { action: 'invoice.created', module: 'Invoices', recordId: inv._id, recordLabel: number, new: { total: inv.total, customer: c.code } }, session);
      if (inv.itemDiscount + inv.billDiscount > 0) await audit(actor, { action: 'discount.applied', module: 'Invoices', recordId: inv._id, recordLabel: number, new: { discount: inv.itemDiscount + inv.billDiscount }, reason: input.discountReason }, session);
      for (const i of r.items) if (i.overrideReason) await audit(actor, { action: 'price.overridden', module: 'Invoices', recordId: inv._id, recordLabel: `${number} ${i.description}`, old: { price: i.listPrice }, new: { price: i.unitPrice }, reason: i.overrideReason }, session);
      if (input.draft) await Invoice.deleteOne({ _id: input.draft, status: 'Draft' }, { session });
      if (input.payments.length) return addPayments(inv._id, input.payments, input.idempotencyKey, actor, session);
      await settle(inv, actor, session); // covers a bill fully paid with points
      return inv;
    });
    await afterPaid(invoice);
    return { invoice, repeated: false };
  } catch (e) {
    if (isDup(e, 'idempotencyKey')) { const i = await repeat(); if (i) return { invoice: i, repeated: true }; }
    throw e;
  }
}

export async function saveDraft(input: any, actor: Actor) {
  const r = await resolve(input, actor, { strict: false });
  if (!r.customer) throw fieldError('customer', 'Choose an active customer');
  const { draft, ...payload } = input;
  const doc = { customer: r.customer._id, customerSnapshot: { name: r.customer.name, phone: r.customer.phone, code: r.customer.code }, items: r.items, ...r.totals, balance: r.totals.total, pointsRedeemed: r.points, draftPayload: payload, status: 'Draft', date: new Date(), createdByName: actor.name };
  if (draft) {
    const d = await Invoice.findOneAndUpdate({ _id: draft, status: 'Draft' }, doc, { returnDocument: 'after', runValidators: true });
    if (!d) throw notFound('Draft');
    return d;
  }
  return Invoice.create({ ...doc, createdBy: actor.id });
}
export async function deleteDraft(id: string, actor: Actor) {
  const d = await Invoice.findOneAndDelete({ _id: id, status: 'Draft' }).lean();
  if (!d) throw notFound('Draft');
  await audit(actor, { action: 'draft.deleted', module: 'Invoices', recordId: id, old: { customer: d.customerSnapshot, total: d.total } });
}

export async function recordPayment(input: any, actor: Actor) {
  const first = () => Payment.findOne({ idempotencyKey: `${input.idempotencyKey}:0` }).lean();
  const repeat = async () => {
    const p = await first();
    if (!p) return null;
    if (String(p.createdBy) !== actor.id || String(p.invoice) !== input.invoice) throw conflict('This request key was already used');
    return { invoice: await Invoice.findById(p.invoice), repeated: true };
  };
  const done = await repeat();
  if (done) return done;
  if (!(await Invoice.exists({ _id: input.invoice, status: { $ne: 'Draft' } }))) throw notFound('Invoice');
  await ensureCounter('payment');
  try {
    const invoice = await withTxn((session) => addPayments(input.invoice, input.payments, input.idempotencyKey, actor, session));
    await afterPaid(invoice);
    return { invoice, repeated: false };
  } catch (e) {
    if (isDup(e, 'idempotencyKey')) { const r = await repeat(); if (r) return r; }
    throw e;
  }
}

/** Money back. The payment rows stay; a refund row is added and earned points are reversed in proportion. */
export async function refundInvoice(id: string, input: any, actor: Actor) {
  const repeat = async () => {
    const p = await Refund.findOne({ idempotencyKey: input.idempotencyKey }).lean();
    if (!p) return null;
    if (String(p.createdBy) !== actor.id || String(p.invoice) !== id) throw conflict('This request key was already used');
    return { refund: p, invoice: await Invoice.findById(p.invoice), repeated: true };
  };
  const done = await repeat();
  if (done) return done;
  await ensureCounter('refund');
  const loyalty = (await getSettings()).loyalty;
  try {
    return await withTxn(async (session) => {
      const inv = await Invoice.findById(id).session(session);
      if (!inv || inv.status === 'Draft') throw notFound('Invoice');
      if (inv.status === 'Cancelled') throw conflict('This invoice was cancelled');
      const left = inv.amountPaid - inv.amountRefunded;
      if (input.amount > left) throw fieldError('amount', left ? `At most ${(left / 100).toFixed(2)} can be refunded` : 'Nothing is left to refund');
      const number = `REF-${pad(await nextInTxn('refund', session))}`;
      const [refund] = await Refund.create([{ ...input, number, invoice: inv._id, customer: inv.customer, createdBy: actor.id, createdByName: actor.name }], { session });
      inv.amountRefunded += input.amount;
      const full = inv.amountRefunded === inv.amountPaid;
      const target = full ? inv.pointsEarned : Math.floor((inv.pointsEarned * inv.amountRefunded) / inv.total);
      const reverse = target - inv.pointsReversed;
      if (reverse > 0) {
        // May take the balance below zero when the points were already spent; later earnings repay it.
        await post({ customer: inv.customer, type: 'Reversed', points: -reverse, key: `reverse:${refund._id}`, invoice: inv._id, refund: refund._id, reason: `Refund ${number}` }, actor, session);
        inv.pointsReversed += reverse;
      }
      if (full) {
        inv.status = 'Refunded';
        if (inv.pointsRedeemed) await post({ customer: inv.customer, type: 'Reversed', points: inv.pointsRedeemed, key: `return:${inv._id}`, invoice: inv._id, refund: refund._id, reason: `Points returned: refund ${number}`, expiresAt: expiry(loyalty.expiryDays) }, actor, session);
      }
      await inv.save({ session });
      if (inv.visit) await Visit.updateOne({ _id: inv.visit, invoice: inv._id }, { paymentStatus: inv.status, pointsEarned: inv.pointsEarned - inv.pointsReversed }, { session });
      await audit(actor, { action: 'refund.recorded', module: 'Payments', recordId: refund._id, recordLabel: `${number} for ${inv.number}`, new: { amount: input.amount, method: input.method, pointsReversed: Math.max(0, reverse) }, reason: input.reason }, session);
      return { refund, invoice: inv, repeated: false };
    });
  } catch (e) {
    if (isDup(e, 'idempotencyKey')) { const r = await repeat(); if (r) return r; }
    throw e;
  }
}

/** Cancels an unpaid invoice. The record and its number remain; the visit can be billed again. */
export async function cancelInvoice(id: string, reason: string, actor: Actor) {
  const loyalty = (await getSettings()).loyalty;
  return withTxn(async (session) => {
    const inv = await Invoice.findById(id).session(session);
    if (!inv || inv.status === 'Draft') throw notFound('Invoice');
    if (inv.status === 'Cancelled') return inv;
    if (inv.amountPaid > 0) throw conflict('Payments are recorded on this invoice. Refund them instead of cancelling.');
    const old = inv.status;
    Object.assign(inv, { status: 'Cancelled', cancelReason: reason, cancelledAt: new Date(), cancelledBy: actor.id, activeVisit: undefined });
    if (inv.pointsEarned > inv.pointsReversed) {
      await post({ customer: inv.customer, type: 'Reversed', points: -(inv.pointsEarned - inv.pointsReversed), key: `reverse:${inv._id}`, invoice: inv._id, reason: 'Invoice cancelled' }, actor, session);
      inv.pointsReversed = inv.pointsEarned;
    }
    if (inv.pointsRedeemed) await post({ customer: inv.customer, type: 'Reversed', points: inv.pointsRedeemed, key: `return:${inv._id}`, invoice: inv._id, reason: 'Invoice cancelled: points returned', expiresAt: expiry(loyalty.expiryDays) }, actor, session);
    await inv.save({ session });
    if (inv.visit) await Visit.updateOne({ _id: inv.visit, invoice: inv._id }, { $unset: { invoice: 1 }, $set: { billAmount: 0, paymentStatus: 'Not Billed', pointsRedeemed: 0, pointsEarned: 0 } }, { session });
    await audit(actor, { action: 'invoice.cancelled', module: 'Invoices', recordId: inv._id, recordLabel: inv.number, old: { status: old }, new: { status: 'Cancelled' }, reason }, session);
    return inv;
  });
}

/** Unguessable, expiring link so a customer can open their own PDF. */
export async function shareLink(id: string) {
  const inv = await Invoice.findOne({ _id: id, status: { $ne: 'Draft' } });
  if (!inv) throw notFound('Invoice');
  if (inv.status === 'Cancelled') throw badRequest('This invoice was cancelled');
  const days = (await getSettings()).invoice.shareLinkDays;
  if (!inv.shareToken || !inv.shareExpires || inv.shareExpires < new Date()) inv.shareToken = crypto.randomBytes(24).toString('base64url');
  inv.shareExpires = new Date(Date.now() + days * 86_400_000);
  await inv.save();
  return inv;
}
