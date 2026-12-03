import type { ClientSession } from 'mongoose';
import { withTxn } from '../config/db';
import { Customer, LoyaltyTransaction } from '../models';
import type { Actor } from '../types';
import { conflict, notFound } from '../utils/errors';
import { DAY } from '../utils/dates';
import { audit } from './audit';
import { getSettings } from './settings';

type Entry = { customer: unknown; type: string; points: number; key: string; invoice?: unknown; refund?: unknown; reason?: string; expiresAt?: Date };

/** The only code that changes a balance: one ledger row and one balance change in the same transaction. */
export async function post(e: Entry, actor: Actor | null, session: ClientSession) {
  if (!e.points) return null;
  const filter: any = { _id: e.customer };
  if (e.type === 'Redeemed') filter.loyaltyBalance = { $gte: -e.points };
  const c = await Customer.findOneAndUpdate(filter, { $inc: { loyaltyBalance: e.points } }, { session, returnDocument: 'after' }).lean();
  if (!c) throw conflict('Not enough loyalty points', 'INSUFFICIENT_POINTS');
  const [t] = await LoyaltyTransaction.create([{ ...e, balanceAfter: c.loyaltyBalance, createdBy: actor?.id, username: actor?.name ?? 'System' }], { session });
  return t;
}

export const expiry = (days: number) => (days > 0 ? new Date(Date.now() + days * DAY) : undefined);

/** Points for a fully paid invoice. The key makes a second award impossible. */
export async function award(invoice: any, actor: Actor, session: ClientSession): Promise<number> {
  const s = (await getSettings()).loyalty;
  if (!s.enabled) return 0;
  if (await LoyaltyTransaction.exists({ key: `earn:${invoice._id}` }).session(session)) return 0;
  const points = invoice.items.reduce((n: number, i: any) => n + (!s.earnOnDiscounted && i.discount + i.billDiscount > 0 ? 0 : i.loyaltyPoints), 0);
  await post({ customer: invoice.customer, type: 'Earned', points, key: `earn:${invoice._id}`, invoice: invoice._id, expiresAt: expiry(s.expiryDays) }, actor, session);
  return points;
}

/** What a customer may redeem against an amount, and why not if they may not. */
export function redemption(s: any, customer: any, available: number) {
  if (!s.enabled) return { max: 0, reason: 'Loyalty is switched off' };
  if ((customer?.visitCount ?? 0) < s.minVisitsToRedeem) return { max: 0, reason: `Available after ${s.minVisitsToRedeem} visits` };
  const byAmount = Math.floor(Math.floor((available * s.maxRedeemPercent) / 100) / s.pointValue);
  const max = Math.max(0, Math.min(customer?.loyaltyBalance ?? 0, byAmount, s.maxRedeemPoints || Infinity));
  if (max < s.minRedeem || max === 0) return { max: 0, reason: s.minRedeem ? `Minimum redemption is ${s.minRedeem} points` : 'No points available' };
  return { max, reason: null };
}

export async function adjust(d: { customer: string; points: number; reason: string; idempotencyKey: string }, actor: Actor) {
  const key = `adjust:${d.idempotencyKey}`;
  const done = await LoyaltyTransaction.findOne({ key }).lean();
  if (done) return done;
  return withTxn(async (session) => {
    const c = await Customer.findById(d.customer).session(session);
    if (!c || c.status === 'Merged') throw notFound('Customer');
    if (c.loyaltyBalance + d.points < 0) throw conflict(`Only ${c.loyaltyBalance} points can be removed`, 'INSUFFICIENT_POINTS');
    const t = await post({ customer: c._id, type: 'Admin Adjustment', points: d.points, key, reason: d.reason, expiresAt: d.points > 0 ? expiry((await getSettings()).loyalty.expiryDays) : undefined }, actor, session);
    await audit(actor, { action: 'loyalty.adjusted', module: 'Loyalty', recordId: c._id, recordLabel: `${c.code} ${c.name}`, old: { balance: c.loyaltyBalance }, new: { balance: c.loyaltyBalance + d.points }, reason: d.reason }, session);
    return t;
  });
}

/**
 * Expires points first in, first out: everything spent so far is treated as using the earliest-expiring points,
 * so only credits past their date that were never used are removed.
 */
export async function expireFor(customer: unknown, now = new Date()) {
  return withTxn(async (session) => {
    const rows = await LoyaltyTransaction.find({ customer }).session(session).lean();
    const lapsed = rows.filter((r: any) => r.points > 0 && r.expiresAt && r.expiresAt <= now).reduce((n: number, r: any) => n + r.points, 0);
    const used = rows.filter((r: any) => r.points < 0).reduce((n: number, r: any) => n - r.points, 0);
    const c = await Customer.findById(customer).session(session).lean();
    const points = Math.min(Math.max(0, lapsed - used), Math.max(0, c?.loyaltyBalance ?? 0));
    if (points) await post({ customer, type: 'Expired', points: -points, key: `expire:${customer}:${now.toISOString()}`, reason: 'Points reached their expiry date' }, null, session);
    return points;
  });
}
export async function expireAll(now = new Date()) {
  let n = 0;
  for (const id of await LoyaltyTransaction.distinct('customer', { points: { $gt: 0 }, expiresAt: { $lte: now } })) n += await expireFor(id, now);
  return n;
}
