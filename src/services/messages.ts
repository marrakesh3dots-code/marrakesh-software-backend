import { Appointment, Customer, MessageLog, MessageTemplate, Visit } from '../models';
import type { Actor } from '../types';
import { forbidden, notFound, badRequest } from '../utils/errors';
import { APPT_UPCOMING } from '../constants/enums';
import { addDays, DAY, istDate, showDate, showTime } from '../utils/dates';
import { waLink } from '../utils/phone';
import { getSettings } from './settings';

/** Mongo filter for each customer segment, using the configured thresholds. */
export async function segmentFilter(key: string): Promise<any> {
  const r = (await getSettings()).retention;
  const ago = (d: number) => new Date(Date.now() - d * DAY);
  const base: any = { status: 'Active' };
  const today = istDate();
  switch (key) {
    case 'recent': return { ...base, lastVisitAt: { $gte: ago(r.recentDays) } };
    case 'due': return { ...base, nextVisitDate: { $gt: '', $lte: addDays(today, r.dueWindowDays) } };
    case 'inactive1': return { ...base, lastVisitAt: { $lt: ago(r.inactive1), $gte: ago(r.inactive2) } };
    case 'inactive2': return { ...base, lastVisitAt: { $lt: ago(r.inactive2), $gte: ago(r.inactive3) } };
    case 'inactive3': return { ...base, lastVisitAt: { $lt: ago(r.inactive3) } };
    case 'vip': return { ...base, tags: 'VIP' };
    case 'missed': return { ...base, _id: { $in: await Appointment.distinct('customer', { status: 'No Show', start: { $gte: ago(r.missedDays) } }) } };
    case 'birthday': return { ...base, birthdayMD: { $in: Array.from({ length: r.birthdayWindowDays + 1 }, (_, i) => addDays(today, i).slice(5)) } };
    case 'points': return { ...base, loyaltyBalance: { $gt: 0 } };
    case 'no_future': return { ...base, visitCount: { $gt: 0 }, _id: { $nin: await Appointment.distinct('customer', { status: { $in: APPT_UPCOMING }, start: { $gte: new Date() } }) } };
    default: throw badRequest('Unknown segment');
  }
}
export const SEGMENT_KEYS = ['recent', 'due', 'inactive1', 'inactive2', 'inactive3', 'vip', 'missed', 'birthday', 'points', 'no_future'];

/** Fills template variables from live records. Unknown values become blank rather than showing braces. */
export async function render(body: string, customer: any, appointmentId?: string) {
  const s = await getSettings();
  const [appt, visit] = await Promise.all([
    appointmentId ? Appointment.findOne({ _id: appointmentId, customer: customer._id }).lean() : Appointment.findOne({ customer: customer._id, status: { $in: APPT_UPCOMING }, start: { $gte: new Date() } }).sort({ start: 1 }).lean(),
    Visit.findOne({ customer: customer._id, status: 'Completed' }).sort({ completedAt: -1 }).lean(),
  ]);
  const missed = appt ? null : await Appointment.findOne({ customer: customer._id, status: 'No Show' }).sort({ start: -1 }).lean();
  const a = appt ?? missed;
  const vars: Record<string, string> = {
    customer_name: customer.name.split(' ')[0], salon_name: s.salon.name,
    service_name: (a ?? visit)?.services?.map((x: any) => x.name).join(', ') ?? 'your service',
    appointment_date: a ? showDate(a.date) : '', appointment_time: a ? showTime(a.start) : '',
    loyalty_points: String(Math.max(0, customer.loyaltyBalance)), last_visit_date: customer.lastVisitAt ? showDate(customer.lastVisitAt) : '',
  };
  const missing = [...body.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).filter((k) => !vars[k]);
  return { text: body.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => vars[k] ?? ''), missing: [...new Set(missing)] };
}

/** Builds a message and its click-to-chat link. Saving records it as Prepared, never as sent. */
export async function prepare(d: any, actor: Actor) {
  const customer = await Customer.findOne({ _id: d.customer, status: 'Active' }).lean();
  if (!customer) throw notFound('Customer');
  const template = d.template ? await MessageTemplate.findById(d.template).lean() : null;
  if (d.template && !template) throw notFound('Template');
  if (!template && !d.body) throw badRequest('Choose a template or write a message');
  const category = template?.category ?? 'Marketing';
  const r = (await getSettings()).retention;
  if (category === 'Marketing') {
    if (customer.marketingConsent === 'Opted Out') throw forbidden(`${customer.name} has opted out of marketing messages`, 'CONSENT');
    if (r.requireOptIn && customer.marketingConsent !== 'Opted In') throw forbidden(`${customer.name} has not opted in to marketing messages`, 'CONSENT');
  }
  const { text, missing } = await render(d.body ?? template.body, customer, d.appointment);
  const phone = customer.whatsapp || customer.phone;
  const link = waLink(phone, text);
  if (!d.save) return { text, missing, link, consent: customer.marketingConsent };
  const log = await MessageLog.create({ customer: customer._id, template: template?._id, templateName: template?.name, category, segment: d.segment, phone, body: text, createdBy: actor.id, username: actor.name });
  return { text, missing, link, consent: customer.marketingConsent, log };
}

/** Opening WhatsApp and confirming a send are separate facts, each recorded on its own. */
export async function setStatus(id: string, status: string, note: string | undefined) {
  const log = await MessageLog.findById(id);
  if (!log) throw notFound('Message');
  if (status === 'WhatsApp Opened' && log.status !== 'Prepared') return log; // never downgrade a confirmed status
  if (status === 'Prepared') throw badRequest('A message cannot go back to Prepared');
  log.status = status;
  if (status === 'WhatsApp Opened') log.openedAt = new Date();
  if (status === 'Manually Confirmed Sent') log.confirmedAt = new Date();
  if (note !== undefined) log.note = note;
  return log.save();
}
