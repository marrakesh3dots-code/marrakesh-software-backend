import { OPEN_LEAD_STATUSES, SALE_STATUSES } from '../constants/enums';
import { Appointment, AuditLog, Customer, Invoice, Lead, LoyaltyTransaction, Payment, Refund, User, Visit } from '../models';
import { DAY, istDate, type Range, TZ } from '../utils/dates';
import { staffPerformance } from './performance';
import { getSettings } from './settings';

export type Format = 'text' | 'number' | 'money' | 'percent' | 'date';
export type Report = {
  summary: { label: string; value: number | string; format: Format }[];
  columns: { key: string; label: string; format: Format }[];
  rows: Record<string, any>[];
  chart?: { type: 'bar' | 'line'; x: string; y: { key: string; label: string; format: Format }[] };
};
type Def = { key: string; group: string; title: string; perm: string; run: (r: Range) => Promise<Report> };

const col = (key: string, label: string, format: Format = 'text') => ({ key, label, format });
const sum = (label: string, value: number | string, format: Format = 'number') => ({ label, value, format });
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : 0);
const total = (rows: any[], k: string) => rows.reduce((a, r) => a + (r[k] ?? 0), 0);
const sales = (r: Range) => ({ status: { $in: SALE_STATUSES }, date: { $gte: r.from, $lt: r.to } });
const within = (f: string, r: Range) => ({ [f]: { $gte: r.from, $lt: r.to } });
/** Share of a bill kept after refunds. */
const KEEP = { $cond: [{ $gt: ['$total', 0] }, { $subtract: [1, { $divide: ['$amountRefunded', '$total'] }] }, 1] };
const day = (field: string, format = '%Y-%m-%d') => ({ $dateToString: { date: field, format, timezone: TZ } });

export async function salesBy(r: Range, format: string) {
  const [inv, ref] = await Promise.all([
    Invoice.aggregate([{ $match: sales(r) }, { $group: { _id: day('$date', format), bills: { $sum: 1 }, gross: { $sum: '$subtotal' }, discount: { $sum: { $add: ['$itemDiscount', '$billDiscount', '$loyaltyDiscount'] } }, tax: { $sum: '$tax' }, total: { $sum: '$total' } } }, { $sort: { _id: 1 } }]),
    Refund.aggregate([{ $match: within('date', r) }, { $group: { _id: day('$date', format), v: { $sum: '$amount' } } }]),
  ]);
  const rows = new Map<string, any>(inv.map((i) => [i._id, { period: i._id, bills: i.bills, gross: i.gross, discount: i.discount, tax: i.tax, total: i.total, refunds: 0, net: i.total, average: Math.round(i.total / i.bills) }]));
  for (const x of ref) {
    const row = rows.get(x._id) ?? { period: x._id, bills: 0, gross: 0, discount: 0, tax: 0, total: 0, refunds: 0, net: 0, average: 0 };
    row.refunds = x.v; row.net = row.total - x.v;
    rows.set(x._id, row);
  }
  return [...rows.values()].sort((a, b) => a.period.localeCompare(b.period));
}
const periodReport = (format: string) => async (r: Range): Promise<Report> => {
  const rows = await salesBy(r, format);
  const bills = total(rows, 'bills');
  return {
    summary: [sum('Sales', total(rows, 'total'), 'money'), sum('Refunds', total(rows, 'refunds'), 'money'), sum('Net sales', total(rows, 'net'), 'money'), sum('Bills', bills), sum('Average bill', bills ? Math.round(total(rows, 'total') / bills) : 0, 'money'), sum('Tax', total(rows, 'tax'), 'money')],
    columns: [col('period', 'Period'), col('bills', 'Bills', 'number'), col('gross', 'Gross', 'money'), col('discount', 'Discounts', 'money'), col('tax', 'Tax', 'money'), col('total', 'Sales', 'money'), col('refunds', 'Refunds', 'money'), col('net', 'Net', 'money'), col('average', 'Average bill', 'money')],
    rows, chart: { type: rows.length > 14 ? 'line' : 'bar', x: 'period', y: [{ key: 'net', label: 'Net sales', format: 'money' }] },
  };
};
/** Revenue by a line-item field, excluding tax and net of refunds. */
export async function revenueBy(r: Range, id: any, limit = 1000) {
  return Invoice.aggregate([
    { $match: sales(r) }, { $addFields: { keep: KEEP } }, { $unwind: '$items' },
    { $group: { _id: id, qty: { $sum: '$items.qty' }, revenue: { $sum: { $multiply: ['$items.taxable', '$keep'] } }, discount: { $sum: { $add: ['$items.discount', '$items.billDiscount'] } } } },
    { $project: { _id: 0, name: { $ifNull: ['$_id', 'Not set'] }, qty: 1, discount: 1, revenue: { $round: ['$revenue', 0] } } }, { $sort: { revenue: -1 } }, { $limit: limit },
  ]);
}
const revenueReport = (label: string, id: any) => async (r: Range): Promise<Report> => {
  const rows = (await revenueBy(r, id));
  const all = total(rows, 'revenue');
  return {
    summary: [sum('Revenue excl. tax', all, 'money'), sum('Services sold', total(rows, 'qty'))],
    columns: [col('name', label), col('qty', 'Quantity', 'number'), col('revenue', 'Revenue excl. tax', 'money'), col('share', 'Share', 'percent')],
    rows: rows.map((x: any) => ({ ...x, share: pct(x.revenue, all) })), chart: { type: 'bar', x: 'name', y: [{ key: 'revenue', label: 'Revenue', format: 'money' }] },
  };
};
const named = (pop: any, k = 'name') => pop?.[k] ?? '';

const list: Def[] = [
  // Leads
  { key: 'lead-sources', group: 'Leads', title: 'Lead sources and conversion', perm: 'leads.view', run: async (r) => {
    const rows = (await Lead.aggregate([{ $match: within('createdAt', r) }, { $group: { _id: '$source', leads: { $sum: 1 }, converted: { $sum: { $cond: [{ $eq: ['$status', 'Converted'] }, 1, 0] } }, lost: { $sum: { $cond: [{ $eq: ['$status', 'Lost'] }, 1, 0] } }, revenue: { $sum: '$convertedAmount' } } }, { $sort: { leads: -1 } }])).map((x) => ({ source: x._id, leads: x.leads, converted: x.converted, lost: x.lost, rate: pct(x.converted, x.leads), revenue: x.revenue }));
    const n = total(rows, 'leads');
    return { summary: [sum('Total leads', n), sum('Converted', total(rows, 'converted')), sum('Lost', total(rows, 'lost')), sum('Conversion rate', pct(total(rows, 'converted'), n), 'percent')], columns: [col('source', 'Source'), col('leads', 'Leads', 'number'), col('converted', 'Converted', 'number'), col('lost', 'Lost', 'number'), col('rate', 'Conversion', 'percent'), col('revenue', 'First bill value', 'money')], rows, chart: { type: 'bar', x: 'source', y: [{ key: 'leads', label: 'Leads', format: 'number' }, { key: 'converted', label: 'Converted', format: 'number' }] } };
  } },
  { key: 'lead-interest', group: 'Leads', title: 'Service interest', perm: 'leads.view', run: async (r) => {
    const rows = (await Lead.aggregate([{ $match: within('createdAt', r) }, { $group: { _id: { $cond: [{ $gt: ['$interestedService', ''] }, '$interestedService', 'Not stated'] }, leads: { $sum: 1 }, converted: { $sum: { $cond: [{ $eq: ['$status', 'Converted'] }, 1, 0] } } } }, { $sort: { leads: -1 } }])).map((x) => ({ service: x._id, leads: x.leads, converted: x.converted, rate: pct(x.converted, x.leads) }));
    return { summary: [sum('Total leads', total(rows, 'leads'))], columns: [col('service', 'Service'), col('leads', 'Leads', 'number'), col('converted', 'Converted', 'number'), col('rate', 'Conversion', 'percent')], rows, chart: { type: 'bar', x: 'service', y: [{ key: 'leads', label: 'Leads', format: 'number' }] } };
  } },
  { key: 'lead-staff', group: 'Leads', title: 'Lead performance by employee', perm: 'leads.view', run: async (r) => {
    const [g, users] = await Promise.all([Lead.aggregate([{ $match: within('createdAt', r) }, { $group: { _id: '$assignedTo', leads: { $sum: 1 }, attempts: { $sum: '$contactAttempts' }, converted: { $sum: { $cond: [{ $eq: ['$status', 'Converted'] }, 1, 0] } }, lost: { $sum: { $cond: [{ $eq: ['$status', 'Lost'] }, 1, 0] } } } }]), User.find().select('name').lean()]);
    const rows = g.map((x) => ({ name: users.find((u: any) => String(u._id) === String(x._id))?.name ?? 'Unassigned', leads: x.leads, attempts: x.attempts, converted: x.converted, lost: x.lost, rate: pct(x.converted, x.leads) })).sort((a, b) => b.leads - a.leads);
    return { summary: [sum('Total leads', total(rows, 'leads')), sum('Contact attempts', total(rows, 'attempts'))], columns: [col('name', 'Employee'), col('leads', 'Leads', 'number'), col('attempts', 'Contact attempts', 'number'), col('converted', 'Converted', 'number'), col('lost', 'Lost', 'number'), col('rate', 'Conversion', 'percent')], rows };
  } },
  { key: 'lead-lost', group: 'Leads', title: 'Lost leads', perm: 'leads.view', run: async (r) => {
    const rows = (await Lead.find({ status: 'Lost', ...within('createdAt', r) }).sort({ createdAt: -1 }).limit(2000).lean()).map((l: any) => ({ code: l.code, name: l.name, phone: l.phone, source: l.source, service: l.interestedService ?? '', reason: l.lostReason ?? '', date: l.createdAt }));
    return { summary: [sum('Lost leads', rows.length)], columns: [col('code', 'Lead'), col('name', 'Name'), col('phone', 'Mobile'), col('source', 'Source'), col('service', 'Interest'), col('reason', 'Reason'), col('date', 'Received', 'date')], rows };
  } },
  { key: 'lead-overdue', group: 'Leads', title: 'Overdue follow-ups', perm: 'leads.view', run: async () => {
    const rows = (await Lead.find({ archived: false, status: { $in: OPEN_LEAD_STATUSES }, followUpDate: { $gt: '', $lt: istDate() } }).populate('assignedTo', 'name').sort({ followUpDate: 1 }).limit(2000).lean()).map((l: any) => ({ code: l.code, name: l.name, phone: l.phone, status: l.status, assigned: named(l.assignedTo) || 'Unassigned', due: l.followUpDate, days: Math.round((Date.parse(istDate()) - Date.parse(l.followUpDate)) / DAY) }));
    return { summary: [sum('Overdue now', rows.length)], columns: [col('code', 'Lead'), col('name', 'Name'), col('phone', 'Mobile'), col('status', 'Status'), col('assigned', 'Assigned to'), col('due', 'Due', 'date'), col('days', 'Days late', 'number')], rows };
  } },
  // Customers
  { key: 'customer-value', group: 'Customers', title: 'Customer lifetime value', perm: 'customers.view', run: async (r) => {
    const [count, fresh, spend] = await Promise.all([
      Customer.countDocuments({ status: 'Active' }), Customer.countDocuments({ status: 'Active', ...within('registeredAt', r) }),
      Invoice.aggregate([{ $match: { status: { $in: SALE_STATUSES } } }, { $group: { _id: '$customer', bills: { $sum: 1 }, spent: { $sum: { $subtract: ['$amountPaid', '$amountRefunded'] } }, billed: { $sum: '$total' }, first: { $min: '$date' }, last: { $max: '$date' } } }, { $sort: { spent: -1 } }, { $limit: 2000 }, { $lookup: { from: 'customers', localField: '_id', foreignField: '_id', as: 'c' } }, { $unwind: '$c' }]),
    ]);
    const rows = spend.map((x) => ({ code: x.c.code, name: x.c.name, phone: x.c.phone, visits: x.c.visitCount, spent: x.spent, average: Math.round(x.billed / x.bills), everyDays: x.bills > 1 ? Math.round((+x.last - +x.first) / DAY / (x.bills - 1)) : '', last: x.last }));
    return { summary: [sum('Total customers', count), sum('New in period', fresh), sum('Returning customers', spend.filter((x) => x.bills > 1).length), sum('Average lifetime value', rows.length ? Math.round(total(rows, 'spent') / rows.length) : 0, 'money')], columns: [col('code', 'ID'), col('name', 'Name'), col('phone', 'Mobile'), col('visits', 'Visits', 'number'), col('spent', 'Lifetime value', 'money'), col('average', 'Average bill', 'money'), col('everyDays', 'Days between visits', 'number'), col('last', 'Last bill', 'date')], rows };
  } },
  { key: 'customer-retention', group: 'Customers', title: 'New and returning customers', perm: 'customers.view', run: async (r) => {
    const firsts = await Invoice.aggregate([{ $match: { status: { $in: SALE_STATUSES } } }, { $group: { _id: '$customer', first: { $min: '$date' } } }]);
    const first = new Map(firsts.map((f) => [String(f._id), istDate(f.first).slice(0, 7)]));
    const g = await Invoice.aggregate([{ $match: sales(r) }, { $group: { _id: { m: day('$date', '%Y-%m'), c: '$customer' } } }]);
    const m = new Map<string, any>();
    for (const { _id: k } of g) { const row = m.get(k.m) ?? { month: k.m, customers: 0, fresh: 0, returning: 0 }; row.customers++; if (first.get(String(k.c)) === k.m) row.fresh++; else row.returning++; m.set(k.m, row); }
    const rows = [...m.values()].sort((a, b) => a.month.localeCompare(b.month)).map((x) => ({ ...x, rate: pct(x.returning, x.customers) }));
    return { summary: [sum('Customer months', total(rows, 'customers')), sum('New', total(rows, 'fresh')), sum('Returning', total(rows, 'returning')), sum('Returning share', pct(total(rows, 'returning'), total(rows, 'customers')), 'percent')], columns: [col('month', 'Month'), col('customers', 'Customers billed', 'number'), col('fresh', 'New', 'number'), col('returning', 'Returning', 'number'), col('rate', 'Returning share', 'percent')], rows, chart: { type: 'bar', x: 'month', y: [{ key: 'fresh', label: 'New', format: 'number' }, { key: 'returning', label: 'Returning', format: 'number' }] } };
  } },
  { key: 'customer-inactive', group: 'Customers', title: 'Inactive customers', perm: 'customers.view', run: async () => {
    const d = (await getSettings()).retention;
    const rows = (await Customer.find({ status: 'Active', lastVisitAt: { $lt: new Date(Date.now() - d.inactive1 * DAY) } }).sort({ lastVisitAt: 1 }).limit(5000).lean()).map((c: any) => ({ code: c.code, name: c.name, phone: c.phone, visits: c.visitCount, last: c.lastVisitAt, days: Math.floor((Date.now() - +c.lastVisitAt) / DAY), points: c.loyaltyBalance }));
    const over = (n: number) => rows.filter((x) => x.days > n).length;
    return { summary: [d.inactive1, d.inactive2, d.inactive3].map((n) => sum(`Over ${n} days`, over(n))), columns: [col('code', 'ID'), col('name', 'Name'), col('phone', 'Mobile'), col('visits', 'Visits', 'number'), col('last', 'Last visit', 'date'), col('days', 'Days away', 'number'), col('points', 'Points', 'number')], rows };
  } },
  // Appointments
  { key: 'appointment-summary', group: 'Appointments', title: 'Appointments by day', perm: 'appointments.view', run: async (r) => {
    const is = (s: string) => ({ $sum: { $cond: [{ $eq: ['$status', s] }, 1, 0] } });
    const rows = (await Appointment.aggregate([{ $match: { date: { $gte: r.fromDate, $lte: r.toDate } } }, { $group: { _id: '$date', all: { $sum: 1 }, completed: is('Completed'), cancelled: is('Cancelled'), noShow: is('No Show') } }, { $sort: { _id: 1 } }])).map((x) => ({ date: x._id, all: x.all, completed: x.completed, cancelled: x.cancelled, noShow: x.noShow }));
    const n = total(rows, 'all');
    return { summary: [sum('Appointments', n), sum('Completed', total(rows, 'completed')), sum('Cancelled', total(rows, 'cancelled')), sum('No-shows', total(rows, 'noShow')), sum('Completion rate', pct(total(rows, 'completed'), n), 'percent')], columns: [col('date', 'Date', 'date'), col('all', 'Total', 'number'), col('completed', 'Completed', 'number'), col('cancelled', 'Cancelled', 'number'), col('noShow', 'No-shows', 'number')], rows, chart: { type: 'bar', x: 'date', y: [{ key: 'completed', label: 'Completed', format: 'number' }, { key: 'cancelled', label: 'Cancelled', format: 'number' }, { key: 'noShow', label: 'No-show', format: 'number' }] } };
  } },
  { key: 'appointment-staff', group: 'Appointments', title: 'Appointments by staff', perm: 'appointments.view', run: async (r) => {
    const rows = await staffPerformance(r);
    return { summary: [sum('Assignments', total(rows, 'assigned'))], columns: [col('name', 'Staff'), col('assigned', 'Assigned', 'number'), col('completed', 'Completed', 'number'), col('cancelled', 'Cancelled', 'number'), col('noShow', 'No-shows', 'number')], rows: rows.map(({ name, assigned, completed, cancelled, noShow }) => ({ name, assigned, completed, cancelled, noShow })) };
  } },
  { key: 'appointment-service', group: 'Appointments', title: 'Appointments by service', perm: 'appointments.view', run: async (r) => {
    const rows = (await Appointment.aggregate([{ $match: { date: { $gte: r.fromDate, $lte: r.toDate } } }, { $unwind: '$services' }, { $group: { _id: '$services.name', booked: { $sum: 1 }, completed: { $sum: { $cond: [{ $eq: ['$status', 'Completed'] }, 1, 0] } } } }, { $sort: { booked: -1 } }])).map((x) => ({ service: x._id, booked: x.booked, completed: x.completed }));
    return { summary: [sum('Services booked', total(rows, 'booked'))], columns: [col('service', 'Service'), col('booked', 'Booked', 'number'), col('completed', 'Completed', 'number')], rows, chart: { type: 'bar', x: 'service', y: [{ key: 'booked', label: 'Booked', format: 'number' }] } };
  } },
  { key: 'appointment-rebooking', group: 'Appointments', title: 'Rebooking rate', perm: 'appointments.view', run: async (r) => {
    const visits = await Visit.aggregate([{ $match: { status: 'Completed', ...within('completedAt', r) } }, { $group: { _id: '$customer', last: { $max: '$completedAt' } } }, { $lookup: { from: 'appointments', let: { c: '$_id', l: '$last' }, pipeline: [{ $match: { $expr: { $and: [{ $eq: ['$customer', '$$c'] }, { $gt: ['$start', '$$l'] }] }, status: { $nin: ['Cancelled', 'No Show'] } } }, { $sort: { start: 1 } }, { $limit: 1 }], as: 'next' } }, { $lookup: { from: 'customers', localField: '_id', foreignField: '_id', as: 'c' } }, { $unwind: '$c' }]);
    const rows = visits.map((v) => ({ code: v.c.code, name: v.c.name, phone: v.c.phone, last: v.last, next: v.next[0]?.start ?? null, rebooked: v.next.length ? 'Yes' : 'No' })).sort((a, b) => a.rebooked.localeCompare(b.rebooked));
    const yes = rows.filter((x) => x.next).length;
    return { summary: [sum('Customers served', rows.length), sum('Rebooked', yes), sum('Rebooking rate', pct(yes, rows.length), 'percent')], columns: [col('code', 'ID'), col('name', 'Name'), col('phone', 'Mobile'), col('last', 'Last visit', 'date'), col('next', 'Next appointment', 'date'), col('rebooked', 'Rebooked')], rows };
  } },
  // Sales
  { key: 'sales-daily', group: 'Sales', title: 'Daily sales', perm: 'invoices.view', run: periodReport('%Y-%m-%d') },
  { key: 'sales-weekly', group: 'Sales', title: 'Weekly sales', perm: 'invoices.view', run: periodReport('%G-W%V') },
  { key: 'sales-monthly', group: 'Sales', title: 'Monthly sales', perm: 'invoices.view', run: periodReport('%Y-%m') },
  { key: 'sales-yearly', group: 'Sales', title: 'Yearly sales', perm: 'invoices.view', run: periodReport('%Y') },
  { key: 'sales-service', group: 'Sales', title: 'Revenue by service', perm: 'invoices.view', run: revenueReport('Service', '$items.description') },
  { key: 'sales-category', group: 'Sales', title: 'Revenue by category', perm: 'invoices.view', run: revenueReport('Category', '$items.categoryName') },
  { key: 'sales-staff', group: 'Sales', title: 'Revenue by staff', perm: 'invoices.view', run: revenueReport('Staff', '$items.staffName') },
  { key: 'sales-methods', group: 'Sales', title: 'Payment methods', perm: 'payments.view', run: async (r) => {
    const by = (m: any) => m.aggregate([{ $match: within('date', r) }, { $group: { _id: '$method', n: { $sum: 1 }, v: { $sum: '$amount' } } }]);
    const [p, f] = await Promise.all([by(Payment), by(Refund)]);
    const keys = [...new Set([...p, ...f].map((x: any) => x._id))];
    const rows = keys.map((k) => { const a = p.find((x: any) => x._id === k); const b = f.find((x: any) => x._id === k); return { method: k, count: a?.n ?? 0, received: a?.v ?? 0, refunded: b?.v ?? 0, net: (a?.v ?? 0) - (b?.v ?? 0) }; }).sort((a, b) => b.net - a.net);
    return { summary: [sum('Received', total(rows, 'received'), 'money'), sum('Refunded', total(rows, 'refunded'), 'money'), sum('Net collected', total(rows, 'net'), 'money')], columns: [col('method', 'Method'), col('count', 'Payments', 'number'), col('received', 'Received', 'money'), col('refunded', 'Refunded', 'money'), col('net', 'Net', 'money')], rows, chart: { type: 'bar', x: 'method', y: [{ key: 'net', label: 'Net collected', format: 'money' }] } };
  } },
  { key: 'sales-discounts', group: 'Sales', title: 'Discounts', perm: 'invoices.view', run: async (r) => {
    const rows = (await Invoice.find({ ...sales(r), $or: [{ itemDiscount: { $gt: 0 } }, { billDiscount: { $gt: 0 } }] }).sort({ date: -1 }).limit(3000).lean()).map((i: any) => ({ number: i.number, date: i.date, customer: i.customerSnapshot.name, subtotal: i.subtotal, discount: i.itemDiscount + i.billDiscount, pct: pct(i.itemDiscount + i.billDiscount, i.subtotal), reason: i.discountReason ?? '', by: i.createdByName }));
    return { summary: [sum('Discounts', total(rows, 'discount'), 'money'), sum('Bills discounted', rows.length)], columns: [col('number', 'Invoice'), col('date', 'Date', 'date'), col('customer', 'Customer'), col('subtotal', 'Subtotal', 'money'), col('discount', 'Discount', 'money'), col('pct', 'Percent', 'percent'), col('reason', 'Reason'), col('by', 'By')], rows };
  } },
  { key: 'sales-refunds', group: 'Sales', title: 'Refunds', perm: 'payments.view', run: async (r) => {
    const rows = (await Refund.find(within('date', r)).populate('invoice', 'number customerSnapshot').sort({ date: -1 }).limit(3000).lean()).map((x: any) => ({ number: x.number, date: x.date, invoice: x.invoice?.number, customer: x.invoice?.customerSnapshot?.name, method: x.method, amount: x.amount, reason: x.reason, by: x.createdByName }));
    return { summary: [sum('Refunded', total(rows, 'amount'), 'money'), sum('Refunds', rows.length)], columns: [col('number', 'Refund'), col('date', 'Date', 'date'), col('invoice', 'Invoice'), col('customer', 'Customer'), col('method', 'Method'), col('amount', 'Amount', 'money'), col('reason', 'Reason'), col('by', 'By')], rows };
  } },
  { key: 'sales-outstanding', group: 'Sales', title: 'Outstanding amounts', perm: 'invoices.view', run: async () => {
    const rows = (await Invoice.find({ status: { $in: ['Issued', 'Partially Paid'] }, balance: { $gt: 0 } }).sort({ date: 1 }).limit(5000).lean()).map((i: any) => ({ number: i.number, date: i.date, customer: i.customerSnapshot.name, phone: i.customerSnapshot.phone, total: i.total, paid: i.amountPaid, balance: i.balance, days: Math.floor((Date.now() - +i.date) / DAY) }));
    return { summary: [sum('Outstanding now', total(rows, 'balance'), 'money'), sum('Invoices', rows.length)], columns: [col('number', 'Invoice'), col('date', 'Date', 'date'), col('customer', 'Customer'), col('phone', 'Mobile'), col('total', 'Total', 'money'), col('paid', 'Paid', 'money'), col('balance', 'Due', 'money'), col('days', 'Age (days)', 'number')], rows };
  } },
  { key: 'sales-tax', group: 'Sales', title: 'Tax summary', perm: 'invoices.view', run: async (r) => {
    const rows = (await Invoice.aggregate([{ $match: sales(r) }, { $unwind: '$taxBreakup' }, { $unwind: '$taxBreakup.components' }, { $group: { _id: { n: '$taxBreakup.name', r: '$taxBreakup.components.rate', l: '$taxBreakup.components.label' }, taxable: { $sum: '$taxBreakup.taxable' }, amount: { $sum: '$taxBreakup.components.amount' }, n: { $sum: 1 } } }, { $sort: { '_id.n': 1, '_id.l': 1 } }])).map((x) => ({ tax: x._id.n, component: x._id.l, rate: x._id.r, invoices: x.n, taxable: x.taxable, amount: x.amount }));
    return { summary: [sum('Tax charged', total(rows, 'amount'), 'money')], columns: [col('tax', 'Tax'), col('component', 'Component'), col('rate', 'Rate', 'percent'), col('invoices', 'Invoices', 'number'), col('taxable', 'Taxable value', 'money'), col('amount', 'Tax', 'money')], rows };
  } },
  // Loyalty
  { key: 'loyalty-activity', group: 'Loyalty', title: 'Points activity', perm: 'loyalty.view', run: async (r) => {
    const g = await LoyaltyTransaction.aggregate([{ $match: within('createdAt', r) }, { $group: { _id: '$type', n: { $sum: 1 }, p: { $sum: '$points' } } }, { $sort: { _id: 1 } }]);
    const out = (await Customer.aggregate([{ $match: { status: { $ne: 'Merged' } } }, { $group: { _id: null, v: { $sum: '$loyaltyBalance' } } }]))[0]?.v ?? 0;
    const of = (t: string) => Math.abs(g.find((x) => x._id === t)?.p ?? 0);
    return { summary: [sum('Earned', of('Earned')), sum('Redeemed', of('Redeemed')), sum('Expired', of('Expired')), sum('Outstanding now', out)], columns: [col('type', 'Type'), col('count', 'Transactions', 'number'), col('points', 'Points', 'number')], rows: g.map((x) => ({ type: x._id, count: x.n, points: x.p })) };
  } },
  { key: 'loyalty-balances', group: 'Loyalty', title: 'Customer point balances', perm: 'loyalty.view', run: async () => {
    const g = await LoyaltyTransaction.aggregate([{ $group: { _id: { c: '$customer', t: '$type' }, p: { $sum: '$points' } } }]);
    const p = (c: any, t: string) => Math.abs(g.find((x) => String(x._id.c) === String(c) && x._id.t === t)?.p ?? 0);
    const rows = (await Customer.find({ status: 'Active', loyaltyBalance: { $ne: 0 } }).sort({ loyaltyBalance: -1 }).limit(3000).lean()).map((c: any) => ({ code: c.code, name: c.name, phone: c.phone, earned: p(c._id, 'Earned'), redeemed: p(c._id, 'Redeemed'), expired: p(c._id, 'Expired'), balance: c.loyaltyBalance }));
    return { summary: [sum('Customers with points', rows.length), sum('Outstanding points', total(rows, 'balance'))], columns: [col('code', 'ID'), col('name', 'Name'), col('phone', 'Mobile'), col('earned', 'Earned', 'number'), col('redeemed', 'Redeemed', 'number'), col('expired', 'Expired', 'number'), col('balance', 'Balance', 'number')], rows };
  } },
  // Staff
  { key: 'staff-performance', group: 'Staff', title: 'Staff performance', perm: 'invoices.view', run: async (r) => {
    const rows = await staffPerformance(r);
    return { summary: [sum('Services performed', total(rows, 'services')), sum('Revenue excl. tax', total(rows, 'revenue'), 'money')], columns: [col('name', 'Staff'), col('services', 'Services', 'number'), col('revenue', 'Revenue excl. tax', 'money'), col('averageValue', 'Average service', 'money'), col('assigned', 'Appointments', 'number'), col('completed', 'Completed', 'number'), col('noShow', 'No-shows', 'number'), col('repeatCustomers', 'Repeat customers', 'number'), col('rating', 'Rating', 'number')], rows, chart: { type: 'bar', x: 'name', y: [{ key: 'revenue', label: 'Revenue', format: 'money' }] } };
  } },
  // Users
  { key: 'user-activity', group: 'Users', title: 'User activity', perm: 'audit_logs.view', run: async (r) => {
    const is = (...a: string[]) => ({ $sum: { $cond: [{ $in: ['$action', a] }, 1, 0] } });
    const has = (re: string) => ({ $sum: { $cond: [{ $regexMatch: { input: '$action', regex: re } }, 1, 0] } });
    const rows = (await AuditLog.aggregate([{ $match: { user: { $ne: null }, ...within('createdAt', r) } }, { $group: { _id: '$user', name: { $last: '$username' }, leads: has('^lead\\.'), customers: is('customer.created'), appointments: has('^appointment\\.'), invoices: is('invoice.created'), discounts: is('discount.applied'), modified: has('updated|changed'), all: { $sum: 1 } } }, { $sort: { all: -1 } }])).map(({ _id, ...x }) => x);
    return { summary: [sum('Recorded actions', total(rows, 'all'))], columns: [col('name', 'User'), col('leads', 'Leads processed', 'number'), col('customers', 'Customers created', 'number'), col('appointments', 'Appointments handled', 'number'), col('invoices', 'Invoices', 'number'), col('discounts', 'Discounts', 'number'), col('modified', 'Records modified', 'number'), col('all', 'All actions', 'number')], rows };
  } },
];
export const REPORTS = new Map(list.map((d) => [d.key, d]));
