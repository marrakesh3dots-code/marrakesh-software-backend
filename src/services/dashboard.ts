import { APPT_UPCOMING, OPEN_LEAD_STATUSES, SALE_STATUSES } from '../constants/enums';
import { hasAny } from '../middleware/auth';
import { Appointment, AuditLog, Customer, Invoice, Lead, Payment, Refund, Task, Visit } from '../models';
import type { Actor } from '../types';
import { DAY, istDate, type Range, range } from '../utils/dates';
import { revenueBy, salesBy } from './reports';
import { staffPerformance } from './performance';
import { getSettings } from './settings';

/** Each block is computed only for users who may see it; others receive null. */
export async function dashboard(r: Range, actor: Actor) {
  const may = (...p: string[]) => hasAny(actor, ...p);
  const when = <T>(okay: boolean, f: () => Promise<T>) => (okay ? f() : Promise.resolve(null));
  const today = istDate(); const t = range(today, today);
  const s = await getSettings();
  const appts = may('appointments.view'); const inv = may('invoices.view'); const leads = may('leads.view'); const cust = may('customers.view');
  const pop = [{ path: 'customer', select: 'name code' }, { path: 'services.staff', select: 'name color' }];
  const netToday = async () => {
    const [a, b] = await Promise.all([Invoice.aggregate([{ $match: { status: { $in: SALE_STATUSES }, date: { $gte: t.from, $lt: t.to } } }, { $group: { _id: null, v: { $sum: '$total' }, n: { $sum: 1 } } }]), Refund.aggregate([{ $match: { date: { $gte: t.from, $lt: t.to } } }, { $group: { _id: null, v: { $sum: '$amount' } } }])]);
    return { net: (a[0]?.v ?? 0) - (b[0]?.v ?? 0), bills: a[0]?.n ?? 0 };
  };
  const followUps = async () => {
    const [l, k] = await Promise.all([
      leads ? Lead.find({ archived: false, status: { $in: OPEN_LEAD_STATUSES }, followUpDate: { $gt: '', $lte: today } }).sort({ followUpDate: 1 }).limit(8).select('name phone followUpDate status').lean() : [],
      may('retention.view') ? Task.find({ status: 'Open', dueDate: { $lte: today } }).sort({ dueDate: 1 }).limit(8).populate('customer', 'name').lean() : [],
    ]);
    return [...l.map((x: any) => ({ kind: 'lead', id: x._id, title: x.name, detail: x.status, due: x.followUpDate })), ...k.map((x: any) => ({ kind: 'task', id: x._id, title: x.title, detail: x.customer?.name, due: x.dueDate, customer: x.customer?._id }))].sort((a, b) => a.due.localeCompare(b.due)).slice(0, 8);
  };
  const [newLeads, apptsToday, sales, visits, dueLeads, dueTasks, missed, inactive, upcomingN, salesChart, apptBy, leadBy, recent, todayList, upcoming, follow, topServices, staff, payments] = await Promise.all([
    when(leads, () => Lead.countDocuments({ createdAt: { $gte: t.from, $lt: t.to } })),
    when(appts, () => Appointment.countDocuments({ date: today, status: { $ne: 'Cancelled' } })),
    when(inv, netToday),
    when(may('visits.view'), () => Visit.countDocuments({ status: 'Completed', completedAt: { $gte: t.from, $lt: t.to } })),
    when(leads, () => Lead.countDocuments({ archived: false, status: { $in: OPEN_LEAD_STATUSES }, followUpDate: { $gt: '', $lte: today } })),
    when(may('retention.view'), () => Task.countDocuments({ status: 'Open', dueDate: { $lte: today } })),
    when(appts, () => Appointment.countDocuments({ status: 'No Show', date: { $gte: r.fromDate, $lte: r.toDate } })),
    when(cust, () => Customer.countDocuments({ status: 'Active', lastVisitAt: { $lt: new Date(Date.now() - s.retention.inactive1 * DAY) } })),
    when(appts, () => Appointment.countDocuments({ status: { $in: APPT_UPCOMING }, start: { $gte: new Date() } })),
    when(inv, () => salesBy(r, +r.to - +r.from > 92 * DAY ? '%Y-%m' : '%Y-%m-%d')),
    when(appts, () => Appointment.aggregate([{ $match: { date: { $gte: r.fromDate, $lte: r.toDate } } }, { $group: { _id: '$status', n: { $sum: 1 } } }])),
    when(leads, () => Lead.aggregate([{ $match: { createdAt: { $gte: r.from, $lt: r.to } } }, { $group: { _id: '$status', n: { $sum: 1 } } }])),
    when(cust, () => AuditLog.find({ module: { $in: ['Customers', 'Appointments', 'Visits', ...(inv ? ['Invoices'] : []), ...(may('payments.view') ? ['Payments'] : []), ...(leads ? ['Leads'] : [])] } }).sort({ createdAt: -1 }).limit(8).select('action module recordId recordLabel username createdAt').lean()),
    when(appts, () => Appointment.find({ date: today, status: { $ne: 'Cancelled' } }).sort({ start: 1 }).limit(12).populate(pop).lean()),
    when(appts, () => Appointment.find({ date: { $gt: today }, status: { $in: APPT_UPCOMING } }).sort({ start: 1 }).limit(6).populate(pop).lean()),
    when(leads || may('retention.view'), followUps),
    when(inv, () => revenueBy(r, '$items.description', 6)),
    when(inv && may('staff.view'), async () => (await staffPerformance(r)).filter((x) => x.services || x.assigned).sort((a, b) => b.revenue - a.revenue).slice(0, 6)),
    when(may('payments.view'), () => Payment.find().sort({ date: -1 }).limit(6).populate('customer', 'name').populate('invoice', 'number').lean()),
  ]);
  return {
    range: { from: r.fromDate, to: r.toDate },
    kpis: { newLeads, appointmentsToday: apptsToday, salesToday: sales?.net ?? null, billsToday: sales?.bills ?? null, completedVisits: visits, followUpsDue: dueLeads === null && dueTasks === null ? null : (dueLeads ?? 0) + (dueTasks ?? 0), missed, inactive, upcoming: upcomingN, inactiveDays: s.retention.inactive1 },
    salesChart, appointmentsByStatus: apptBy?.map((x: any) => ({ status: x._id, count: x.n })) ?? null, leadsByStatus: leadBy?.map((x: any) => ({ status: x._id, count: x.n })) ?? null,
    recent, today: todayList, upcoming, followUps: follow, topServices, staff, payments,
  };
}
