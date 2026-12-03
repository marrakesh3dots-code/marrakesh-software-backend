import type { ClientSession } from 'mongoose';
import { withTxn } from '../config/db';
import { Appointment, Customer, Service, Visit } from '../models';
import type { Actor } from '../types';
import { conflict, fieldError, forbidden, notFound } from '../utils/errors';
import { istDate, showDate } from '../utils/dates';
import { audit } from './audit';
import { refreshVisits } from './customers';
import { effectivePrice } from './pricing';
import { nextCode } from './sequence';

/** Returns the appointment's visit, creating it on first call. A unique index backs this up. */
export async function visitFromAppointment(a: any, code: string, actor: Actor, session: ClientSession) {
  const existing = await Visit.findOne({ appointment: a._id }).session(session);
  if (existing) {
    if (existing.status === 'Cancelled') { existing.status = 'Open'; await existing.save({ session }); }
    return existing;
  }
  const [v] = await Visit.create([{
    code, customer: a.customer, appointment: a._id, date: istDate(), startedAt: new Date(), createdBy: actor.id, notes: a.notes,
    services: a.services.map((l: any) => ({ service: l.service, variant: l.variant, name: l.name, variantName: l.variantName, staff: l.staff, duration: l.duration, price: l.price, qty: 1 })),
  }], { session });
  await audit(actor, { action: 'visit.created', module: 'Visits', recordId: v._id, recordLabel: code, new: { appointment: a.code } }, session);
  return v;
}

export const openVisit = (customer: unknown, session?: ClientSession) =>
  Visit.findOne({ customer, invoice: null, status: { $in: ['Open', 'In Progress'] }, date: istDate() }).session(session ?? null);

async function lines(input: any[], old: any[] = []) {
  const services = await Service.find({ _id: { $in: input.map((i) => i.service) } }).lean();
  return input.map((i, n) => {
    const svc: any = services.find((x: any) => String(x._id) === i.service);
    if (!svc) throw fieldError(`services.${n}.service`, 'This service is not available');
    const variant = i.variant ? svc.variants.find((v: any) => String(v._id) === i.variant) : undefined;
    const prev = i._id ? old.find((o) => String(o._id) === i._id) : undefined;
    return {
      ...(prev ? { _id: prev._id, status: prev.status, startedAt: prev.startedAt, completedAt: prev.completedAt } : {}),
      service: svc._id, variant: variant?._id, name: svc.name, variantName: variant?.name, staff: i.staff || undefined, qty: i.qty ?? 1,
      duration: variant?.duration || svc.duration, price: effectivePrice(svc, variant),
    };
  });
}

export async function createWalkIn(data: any, actor: Actor) {
  const c = await Customer.findOne({ _id: data.customer, status: 'Active' }).lean();
  if (!c) throw fieldError('customer', 'Choose an active customer');
  const services = await lines(data.services);
  const code = await nextCode('visit', 'VIS');
  return withTxn(async (session) => {
    // Touching the customer makes two simultaneous walk-in saves conflict instead of both succeeding.
    await Customer.updateOne({ _id: c._id }, { $set: { updatedAt: new Date() } }, { session });
    const open = await openVisit(c._id, session);
    if (open) throw conflict(`${c.name} already has an open visit today (${open.code})`, 'VISIT_OPEN', { visit: open._id });
    const [v] = await Visit.create([{ code, customer: c._id, date: istDate(), services, notes: data.notes, createdBy: actor.id }], { session });
    await audit(actor, { action: 'visit.created', module: 'Visits', recordId: v._id, recordLabel: code, new: { walkIn: true } }, session);
    return v;
  });
}

export async function updateVisit(id: string, data: any, actor: Actor) {
  const v = await Visit.findById(id);
  if (!v) throw notFound('Visit');
  if (v.status === 'Cancelled') throw conflict('This visit was cancelled');
  if (data.services) {
    if (v.invoice) throw conflict('Services cannot change after billing');
    v.services = await lines(data.services, v.services);
  }
  if (data.notes !== undefined) v.notes = data.notes;
  if (data.feedback) v.feedback = data.feedback;
  if (data.nextVisitDate !== undefined) {
    if (data.nextVisitDate && data.nextVisitDate < istDate()) throw fieldError('nextVisitDate', 'Choose a future date');
    v.nextVisitDate = data.nextVisitDate ?? undefined;
    await Customer.updateOne({ _id: v.customer }, data.nextVisitDate ? { nextVisitDate: data.nextVisitDate } : { $unset: { nextVisitDate: 1 } });
  }
  await v.save();
  await audit(actor, { action: 'visit.updated', module: 'Visits', recordId: v._id, recordLabel: v.code, new: { ...data, nextVisitDate: data.nextVisitDate ? showDate(data.nextVisitDate) : undefined } });
  return v;
}

/** Progress of one service. Pass ownStaff to limit the change to that person's lines. */
export async function setLineStatus(id: string, lineId: string, status: string, actor: Actor, ownStaff?: string) {
  const v = await Visit.findById(id);
  if (!v) throw notFound('Visit');
  if (v.status === 'Cancelled' || v.status === 'Completed') throw conflict(`This visit is ${v.status.toLowerCase()}`);
  const l = v.services.id(lineId);
  if (!l) throw notFound('Service');
  if (ownStaff !== undefined && String(l.staff ?? '') !== ownStaff) throw forbidden('This service is assigned to someone else');
  l.status = status;
  l.startedAt = status === 'Pending' ? undefined : (l.startedAt ?? new Date());
  l.completedAt = status === 'Completed' ? new Date() : undefined;
  if (v.status === 'Open' && status !== 'Pending') v.status = 'In Progress';
  await v.save();
  if (v.appointment && status !== 'Pending') {
    await Appointment.updateOne({ _id: v.appointment, status: 'Checked In' }, { $set: { status: 'In Progress' }, $push: { history: { at: new Date(), user: actor.name, action: 'In Progress' } } });
  }
  await audit(actor, { action: 'visit.service_progress', module: 'Visits', recordId: v._id, recordLabel: v.code, new: { service: l.name, status } });
  return v;
}

/** Completes the visit and its appointment, once. */
export async function completeVisit(id: unknown, actor: Actor, session: ClientSession) {
  const v = await Visit.findById(id).session(session);
  if (!v) throw notFound('Visit');
  if (v.status === 'Completed') return v;
  if (v.status === 'Cancelled') throw conflict('This visit was cancelled');
  const now = new Date();
  for (const l of v.services) { l.status = 'Completed'; l.startedAt ??= now; l.completedAt ??= now; }
  v.status = 'Completed';
  v.completedAt = now;
  await v.save({ session });
  if (v.appointment) {
    await Appointment.updateOne({ _id: v.appointment, status: { $nin: ['Completed', 'Cancelled'] } }, { $set: { status: 'Completed', completedAt: now }, $push: { history: { at: now, user: actor.name, action: 'Completed' } } }, { session });
  }
  await refreshVisits(v.customer, session);
  await audit(actor, { action: 'visit.completed', module: 'Visits', recordId: v._id, recordLabel: v.code }, session);
  return v;
}
export const complete = (id: string, actor: Actor) => withTxn((s) => completeVisit(id, actor, s));

export async function cancelVisit(id: string, reason: string, actor: Actor) {
  return withTxn(async (session) => {
    const v = await Visit.findById(id).session(session);
    if (!v) throw notFound('Visit');
    if (v.invoice) throw conflict('This visit has been billed. Cancel or refund the invoice first.');
    if (v.status === 'Cancelled') return v;
    const old = v.status;
    v.status = 'Cancelled';
    v.notes = [v.notes, `Cancelled: ${reason}`].filter(Boolean).join('\n');
    await v.save({ session });
    if (v.appointment) await Appointment.updateOne({ _id: v.appointment }, { $set: { status: 'Cancelled', cancelReason: reason }, $push: { history: { at: new Date(), user: actor.name, action: 'Cancelled', detail: reason } } }, { session });
    await refreshVisits(v.customer, session);
    await audit(actor, { action: 'visit.cancelled', module: 'Visits', recordId: v._id, recordLabel: v.code, old: { status: old }, new: { status: 'Cancelled' }, reason }, session);
    return v;
  });
}
