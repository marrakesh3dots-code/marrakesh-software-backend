import type { ClientSession } from 'mongoose';
import { withTxn } from '../config/db';
import { APPT_BLOCKING, APPT_TRANSITIONS, DAYS } from '../constants/enums';
import { Appointment, Customer, Lead, Service, Staff, Visit } from '../models';
import type { Actor } from '../types';
import { badRequest, conflict, fieldError, forbidden, notFound } from '../utils/errors';
import { addDays, fromIst, istDate, istTime, showDate, showTime, toMin, toTime, weekday } from '../utils/dates';
import { has } from '../middleware/auth';
import { audit } from './audit';
import { logActivity } from './leads';
import { notifyPermission, notifyUsers } from './notifications';
import { effectivePrice } from './pricing';
import { nextCode } from './sequence';
import { getSettings, type Settings } from './settings';
import { completeVisit, visitFromAppointment } from './visits';

type LineIn = { service: string; variant?: string | null; staff?: string | null; start?: string };
const MIN = 60_000;

/** Expands requested services into timed lines. Lines run one after another unless a start time is given. */
async function buildLines(input: LineIn[], date: string, time: string, s: Settings) {
  const services = await Service.find({ _id: { $in: input.map((i) => i.service) } }).lean();
  let cursor = fromIst(date, time).getTime();
  return input.map((i, n) => {
    const svc: any = services.find((x: any) => String(x._id) === i.service);
    if (!svc || !svc.active) throw fieldError(`services.${n}.service`, 'This service is not available');
    const variant = i.variant ? svc.variants.find((v: any) => String(v._id) === i.variant) : undefined;
    if (i.variant && !variant) throw fieldError(`services.${n}.variant`, 'This variation is not available');
    const duration = variant?.duration || svc.duration || s.appointment.defaultDuration;
    const start = i.start ? fromIst(date, i.start).getTime() : cursor;
    const end = start + duration * MIN;
    cursor = Math.max(cursor, end);
    return { service: svc._id, variant: variant?._id, name: svc.name, variantName: variant?.name, duration, price: effectivePrice(svc, variant, date), staff: i.staff || undefined, start: new Date(start), end: new Date(end) };
  });
}

/** Window a person works on a date, or the reason they do not. */
export function workWindow(staff: any, date: string): { start: number; end: number } | string {
  if (staff.status !== 'Active') return `${staff.name} is not active`;
  if (staff.leaves?.some((l: any) => l.from <= date && l.to >= date)) return `${staff.name} is on leave on ${showDate(date)}`;
  const wh = staff.workingHours?.find((w: any) => w.day === weekday(date));
  if (!wh || wh.off) return `${staff.name} does not work on ${DAYS[weekday(date)]}s`;
  return { start: toMin(wh.start), end: toMin(wh.end) };
}
const eligible = (staff: any, service: unknown) => staff.allServices || staff.services.some((x: any) => String(x) === String(service));

/**
 * Checks every rule on the server. Each staff document is written first, so two simultaneous
 * bookings for the same person collide, and the driver retries the loser, which then sees the winner.
 */
async function assertBookable(lines: any[], date: string, s: Settings, session: ClientSession, exclude?: unknown) {
  const cfg = s.appointment;
  const start = Math.min(...lines.map((l) => +l.start)); const end = Math.max(...lines.map((l) => +l.end));
  if (start < Date.now() - 10 * MIN) throw fieldError('time', 'Choose a time in the future');
  if (date > addDays(istDate(), cfg.maxAdvanceDays)) throw fieldError('date', `Bookings open ${cfg.maxAdvanceDays} days ahead`);
  const total = (end - start) / MIN;
  if (total < cfg.minDuration || total > cfg.maxDuration) throw fieldError('services', `Appointments must last ${cfg.minDuration} to ${cfg.maxDuration} minutes`);
  if (istDate(new Date(end - 1)) !== date) throw fieldError('time', 'The appointment must finish on the same day');
  if (cfg.enforceBusinessHours) {
    const bh = s.salon.businessHours.find((h) => h.day === weekday(date));
    if (!bh || bh.off) throw fieldError('date', `The salon is closed on ${DAYS[weekday(date)]}s`);
    if (toMin(istTime(new Date(start))) < toMin(bh.start) || toMin(istTime(new Date(end))) > toMin(bh.end)) throw fieldError('time', `The salon is open ${showTime(fromIst(date, bh.start))} to ${showTime(fromIst(date, bh.end))}`);
  }
  const ids = [...new Set(lines.filter((l) => l.staff).map((l) => String(l.staff)))].sort();
  for (const id of ids) {
    const st = await Staff.findOneAndUpdate({ _id: id }, { $inc: { bookingVersion: 1 } }, { session, returnDocument: 'after' }).lean();
    if (!st) throw notFound('Staff member');
    const w = workWindow(st, date);
    if (typeof w === 'string') throw conflict(w, 'STAFF_UNAVAILABLE');
    const mine = lines.filter((l) => String(l.staff) === id).sort((a, b) => +a.start - +b.start);
    for (let i = 0; i < mine.length; i++) {
      const l = mine[i];
      if (!eligible(st, l.service)) throw conflict(`${st.name} is not assigned to ${l.name}`, 'STAFF_NOT_ELIGIBLE');
      if (toMin(istTime(l.start)) < w.start || toMin(istTime(l.end)) > w.end) throw conflict(`${st.name} works ${showTime(fromIst(date, toTime(w.start)))} to ${showTime(fromIst(date, toTime(w.end)))}`, 'STAFF_UNAVAILABLE');
      if (i && +l.start < +mine[i - 1].end) throw conflict(`${st.name} has two services at the same time in this booking`, 'STAFF_CONFLICT');
      const buf = cfg.bufferMinutes * MIN;
      const clash = await Appointment.findOne({
        ...(exclude ? { _id: { $ne: exclude } } : {}), status: { $in: APPT_BLOCKING },
        services: { $elemMatch: { staff: st._id, start: { $lt: new Date(+l.end + buf) }, end: { $gt: new Date(+l.start - buf) } } },
      }).session(session).lean();
      if (clash) throw conflict(`${st.name} is already booked around ${showTime(l.start)} (${clash.code})`, 'STAFF_CONFLICT');
    }
  }
}

const span = (lines: any[]) => ({ start: new Date(Math.min(...lines.map((l) => +l.start))), end: new Date(Math.max(...lines.map((l) => +l.end))) });
const entry = (actor: Actor | null, action: string, detail?: string) => ({ at: new Date(), user: actor?.name ?? 'System', action, detail });
async function notifyStaff(lines: any[], title: string, actor: Actor, body: string) {
  const ids = lines.map((l) => l.staff).filter(Boolean);
  const users = (await Staff.find({ _id: { $in: ids }, user: { $ne: null } }).distinct('user')).filter((u: any) => String(u) !== actor.id);
  await notifyUsers(users, { type: 'appointment', title, body, link: '/appointments' });
}

export async function createAppointment(data: any, actor: Actor) {
  if (data.services.some((l: LineIn) => l.staff) && !has(actor, 'appointments.assign_staff')) throw forbidden('You cannot assign staff');
  const customer = await Customer.findOne({ _id: data.customer, status: 'Active' }).lean();
  if (!customer) throw fieldError('customer', 'Choose an active customer');
  if (data.lead && !(await Lead.exists({ _id: data.lead }))) throw notFound('Lead');
  const s = await getSettings();
  const lines = await buildLines(data.services, data.date, data.time, s);
  const code = await nextCode('appointment', 'APT');
  const appt = await withTxn(async (session) => {
    await assertBookable(lines, data.date, s, session);
    const [a] = await Appointment.create([{ ...data, code, services: lines, ...span(lines), createdBy: actor.id, history: [entry(actor, 'Created')] }], { session });
    await audit(actor, { action: 'appointment.created', module: 'Appointments', recordId: a._id, recordLabel: `${code} ${customer.name}`, new: { date: data.date, time: data.time, services: lines.map((l) => l.name), status: a.status } }, session);
    return a;
  });
  if (data.lead) {
    // Booking is progress, not revenue: the lead converts only when a bill is paid.
    const r = await Lead.updateOne({ _id: data.lead, status: { $nin: ['Converted', 'Lost'] } }, { status: 'Appointment Scheduled', customer: customer._id, followUpDate: null });
    if (r.modifiedCount) await logActivity(data.lead, 'appointment', `Appointment ${code} booked for ${showDate(data.date)}`, actor);
  }
  await notifyStaff(lines, 'New appointment', actor, `${showDate(data.date)} at ${showTime(appt.start)}`);
  return appt;
}

export async function updateAppointment(id: string, data: any, actor: Actor) {
  const before = await Appointment.findById(id).lean();
  if (!before) throw notFound('Appointment');
  if (!['Requested', 'Pending Confirmation', 'Confirmed', 'Rescheduled'].includes(before.status)) throw conflict(`A ${before.status.toLowerCase()} appointment cannot be edited`);
  const staffOf = (l: any[]) => l.map((x) => String(x.staff ?? '')).join();
  if (staffOf(before.services) !== staffOf(data.services) && !has(actor, 'appointments.assign_staff')) throw forbidden('You cannot assign staff');
  const s = await getSettings();
  const lines = await buildLines(data.services, data.date, data.time, s);
  const moved = data.date !== before.date || +span(lines).start !== +before.start;
  return withTxn(async (session) => {
    await assertBookable(lines, data.date, s, session, before._id);
    const after = await Appointment.findOneAndUpdate({ _id: id, status: before.status }, {
      $set: { date: data.date, services: lines, ...span(lines), notes: data.notes, ...(moved ? { status: 'Rescheduled', reminderSentAt: null } : {}) },
      $push: { history: entry(actor, moved ? 'Rescheduled' : 'Edited', moved ? `From ${showDate(before.date)} ${showTime(before.start)}` : undefined) },
    }, { session, returnDocument: 'after' });
    if (!after) throw conflict('This appointment was just changed by someone else. Reload and try again.');
    await audit(actor, { action: moved ? 'appointment.rescheduled' : 'appointment.updated', module: 'Appointments', recordId: id, recordLabel: before.code, old: { start: before.start, services: before.services.map((l: any) => `${l.name}:${l.staff ?? ''}`) }, new: { start: after.start, services: lines.map((l) => `${l.name}:${l.staff ?? ''}`) } }, session);
    return after;
  });
}

export async function reschedule(id: string, data: any, actor: Actor) {
  const a = await Appointment.findById(id).lean();
  if (!a) throw notFound('Appointment');
  // Keep any parallel layout by shifting each line by the same amount.
  const delta = +fromIst(data.date, data.time) - +a.start;
  const services = a.services.map((l: any) => ({ service: String(l.service), variant: l.variant ? String(l.variant) : null, staff: l.staff ? String(l.staff) : null, start: istTime(new Date(+l.start + delta)) }));
  return updateAppointment(id, { ...data, services, notes: [a.notes, data.reason && `Rescheduled: ${data.reason}`].filter(Boolean).join('\n') }, actor);
}

export async function changeStatus(id: string, to: string, reason: string | undefined, actor: Actor) {
  const a = await Appointment.findById(id).lean();
  if (!a) throw notFound('Appointment');
  if (a.status === to) return a; // repeat click
  if (!APPT_TRANSITIONS[a.status]?.includes(to)) throw conflict(`A ${a.status.toLowerCase()} appointment cannot become ${to.toLowerCase()}`);
  if (to === 'Cancelled') {
    if (!has(actor, 'appointments.cancel')) throw forbidden('You cannot cancel appointments');
    if (!reason) throw fieldError('reason', 'Enter why this appointment is cancelled');
  } else if (!has(actor, 'appointments.edit')) throw forbidden();
  if (to === 'No Show' && +a.start > Date.now()) throw badRequest('Mark a no-show after the appointment time has passed');
  if (to === 'Checked In' && a.date !== istDate()) throw badRequest('Customers can be checked in on the appointment day. Reschedule it first if they came on another day.');
  const s = await getSettings();
  const late = to === 'Cancelled' && s.appointment.cancellationNoticeHours > 0 && +a.start - Date.now() < s.appointment.cancellationNoticeHours * 3_600_000;
  const visitCode = to === 'Checked In' || to === 'Completed' ? await nextCode('visit', 'VIS') : '';

  const result = await withTxn(async (session) => {
    const set: any = { status: to };
    if (to === 'Checked In') set.checkedInAt = new Date();
    if (to === 'Completed') set.completedAt = new Date();
    if (to === 'Cancelled') set.cancelReason = late ? `${reason} (late cancellation)` : reason;
    const after = await Appointment.findOneAndUpdate({ _id: id, status: a.status }, { $set: set, $push: { history: entry(actor, to, reason) } }, { session, returnDocument: 'after' });
    if (!after) throw conflict('This appointment was just changed by someone else. Reload and try again.');
    if (to === 'Checked In' || to === 'Completed') {
      const visit = await visitFromAppointment(after, visitCode, actor, session);
      after.visit = visit._id;
      await after.save({ session });
      if (to === 'Completed') await completeVisit(visit._id, actor, session);
    }
    if (to === 'In Progress') await Visit.updateOne({ appointment: a._id, status: 'Open' }, { status: 'In Progress' }, { session });
    if (to === 'Cancelled' && a.visit) {
      const v = await Visit.findById(a.visit).session(session);
      if (v?.invoice) throw conflict('This visit has been billed. Cancel or refund the invoice first.');
      if (v) { v.status = 'Cancelled'; await v.save({ session }); }
    }
    await audit(actor, { action: `appointment.${to.toLowerCase().replace(/ /g, '_')}`, module: 'Appointments', recordId: id, recordLabel: a.code, old: { status: a.status }, new: { status: to }, reason }, session);
    return after;
  });
  if (to === 'Cancelled') {
    await notifyPermission('appointments.edit', { type: 'cancellation', title: 'Appointment cancelled', body: `${a.code} on ${showDate(a.date)} at ${showTime(a.start)}`, link: `/appointments?id=${id}` });
    await notifyStaff(a.services, 'Appointment cancelled', actor, `${showDate(a.date)} at ${showTime(a.start)}`);
  }
  return result;
}

/** Free start times per staff member for a given length of work. */
export async function availability(date: string, duration: number, services: string[], exclude?: string) {
  const s = await getSettings();
  const staff = await Staff.find({ status: 'Active' }).sort({ name: 1 }).select('name designation color allServices services workingHours leaves status').lean();
  const booked = await Appointment.find({ date, status: { $in: APPT_BLOCKING }, ...(exclude ? { _id: { $ne: exclude } } : {}) }).select('services code').lean();
  const bh = s.salon.businessHours.find((h) => h.day === weekday(date));
  const closed = s.appointment.enforceBusinessHours && (!bh || bh.off);
  const now = date === istDate() ? toMin(istTime(new Date())) : -1;
  const past = date < istDate();
  const buf = s.appointment.bufferMinutes;
  return {
    closed, slotInterval: s.appointment.slotInterval,
    staff: staff.map((st: any) => {
      const w = workWindow(st, date);
      const busy = booked.flatMap((b: any) => b.services.filter((l: any) => String(l.staff) === String(st._id)).map((l: any) => ({ start: istTime(l.start), end: istTime(l.end), code: b.code }))).sort((a: any, b: any) => a.start.localeCompare(b.start));
      const can = services.filter((x) => eligible(st, x));
      const slots: string[] = [];
      if (typeof w !== 'string' && !closed && !past) {
        const from = s.appointment.enforceBusinessHours ? Math.max(w.start, toMin(bh!.start)) : w.start;
        const to = s.appointment.enforceBusinessHours ? Math.min(w.end, toMin(bh!.end)) : w.end;
        for (let t = from; t + duration <= to; t += s.appointment.slotInterval) {
          if (t < now) continue;
          if (!busy.some((b: any) => t < toMin(b.end) + buf && t + duration > toMin(b.start) - buf)) slots.push(toTime(t));
        }
      }
      return { _id: st._id, name: st.name, designation: st.designation, color: st.color, eligibleFor: can, eligible: can.length === services.length, unavailable: typeof w === 'string' ? w : null, hours: typeof w === 'string' ? null : { start: toTime(w.start), end: toTime(w.end) }, busy, slots };
    }),
  };
}
