import mongoose from 'mongoose';
import { SALE_STATUSES } from '../constants/enums';
import { Appointment, Invoice, Staff, Visit } from '../models';
import type { Range } from '../utils/dates';

/** Revenue and services come from invoice line assignments, never from who created the invoice. */
export async function staffPerformance(r: Range, staffId?: string) {
  const one = staffId ? new mongoose.Types.ObjectId(staffId) : null;
  const line = one ? [{ $match: { 'items.staff': one } }] : [{ $match: { 'items.staff': { $ne: null } } }];
  const [staff, sales, appts, feedback] = await Promise.all([
    Staff.find(one ? { _id: one } : {}).select('name code designation status').sort({ name: 1 }).lean(),
    Invoice.aggregate([
      { $match: { status: { $in: SALE_STATUSES }, date: { $gte: r.from, $lt: r.to } } },
      // A refund reduces each line in proportion to its share of the bill.
      { $addFields: { keep: { $cond: [{ $gt: ['$total', 0] }, { $subtract: [1, { $divide: ['$amountRefunded', '$total'] }] }, 1] } } },
      { $unwind: '$items' }, ...line,
      { $group: { _id: '$items.staff', services: { $sum: '$items.qty' }, revenue: { $sum: { $multiply: ['$items.taxable', '$keep'] } }, visits: { $push: { c: '$customer', i: '$_id' } } } },
    ]),
    Appointment.aggregate([
      { $match: { start: { $gte: r.from, $lt: r.to }, ...(one ? { 'services.staff': one } : {}) } },
      { $project: { status: 1, staff: { $setUnion: ['$services.staff', []] } } }, { $unwind: '$staff' },
      { $group: { _id: '$staff', assigned: { $sum: 1 }, completed: { $sum: { $cond: [{ $eq: ['$status', 'Completed'] }, 1, 0] } }, cancelled: { $sum: { $cond: [{ $eq: ['$status', 'Cancelled'] }, 1, 0] } }, noShow: { $sum: { $cond: [{ $eq: ['$status', 'No Show'] }, 1, 0] } } } },
    ]),
    Visit.aggregate([
      { $match: { completedAt: { $gte: r.from, $lt: r.to }, 'feedback.rating': { $gte: 1 } } },
      { $project: { rating: '$feedback.rating', staff: { $setUnion: ['$services.staff', []] } } }, { $unwind: '$staff' }, { $group: { _id: '$staff', rating: { $avg: '$rating' }, n: { $sum: 1 } } },
    ]),
  ]);
  const get = (list: any[], id: unknown) => list.find((x) => String(x._id) === String(id));
  return staff.map((s: any) => {
    const sale = get(sales, s._id); const a = get(appts, s._id); const f = get(feedback, s._id);
    const perCustomer = new Map<string, Set<string>>();
    for (const v of sale?.visits ?? []) { const k = String(v.c); if (!perCustomer.has(k)) perCustomer.set(k, new Set()); perCustomer.get(k)!.add(String(v.i)); }
    const revenue = Math.round(sale?.revenue ?? 0); const services = sale?.services ?? 0;
    return {
      staff: String(s._id), name: s.name, code: s.code, designation: s.designation, assigned: a?.assigned ?? 0, completed: a?.completed ?? 0, cancelled: a?.cancelled ?? 0, noShow: a?.noShow ?? 0,
      services, revenue, averageValue: services ? Math.round(revenue / services) : 0, repeatCustomers: [...perCustomer.values()].filter((x) => x.size > 1).length,
      rating: f ? Math.round(f.rating * 10) / 10 : null, ratings: f?.n ?? 0,
    };
  });
}
