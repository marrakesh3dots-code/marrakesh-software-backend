import type { Request, Response } from 'express';
import { has } from '../middleware/auth';
import { Appointment, Staff, Visit } from '../models';
import * as appts from '../services/appointments';
import * as visits from '../services/visits';
import { forbidden, notFound } from '../utils/errors';
import { contains, created, ok, paginate } from '../utils/http';

/** Staff record linked to the signed-in user. */
async function ownStaff(req: Request) {
  const s = await Staff.findOne({ user: req.user.id }).select('_id').lean();
  if (!s) throw forbidden('Your login is not linked to a staff profile. Ask an administrator.');
  return String(s._id);
}
/** Contact details reach only people who may see customers. */
const customerFields = (req: Request) => ({ path: 'customer', select: has(req.user, 'customers.view') ? 'name code phone tags loyaltyBalance visitCount' : 'name' });
const staffPop = { path: 'services.staff', select: 'name color' };
const hidePrices = (req: Request, list: any[]) => {
  if (has(req.user, 'services.view') && (has(req.user, 'appointments.view') || has(req.user, 'visits.view'))) return list;
  for (const a of list) { for (const l of a.services) delete l.price; delete a.billAmount; delete a.paymentStatus; delete a.invoice; delete a.pointsEarned; delete a.pointsRedeemed; }
  return list;
};

// ---- Appointments ----
export async function listAppointments(req: Request, res: Response) {
  const q = req.valid.query;
  const f: any = {};
  if (q.from || q.to) f.date = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
  for (const k of ['customer', 'status', 'lead']) if (q[k]) f[k] = q[k];
  if (q.service) f['services.service'] = q.service;
  if (q.staff) f['services.staff'] = q.staff;
  if (!has(req.user, 'appointments.view')) f['services.staff'] = await ownStaff(req);
  if (q.q) f.code = contains(q.q);
  const r = await paginate(Appointment, f, q, { populate: [customerFields(req), staffPop], sort: { start: q.from ? 1 : -1 }, sortable: ['start', 'createdAt'] });
  ok(res, hidePrices(req, r.items), 'OK', r.meta);
}
export async function getAppointment(req: Request, res: Response) {
  const a = await Appointment.findById(req.valid.params.id).populate([customerFields(req), staffPop, { path: 'lead', select: 'code name' }, { path: 'visit', select: 'code status invoice' }, { path: 'createdBy', select: 'name' }]).lean();
  if (!a) throw notFound('Appointment');
  if (!has(req.user, 'appointments.view')) { const me = await ownStaff(req); if (!a.services.some((s: any) => String(s.staff?._id) === me)) throw notFound('Appointment'); }
  ok(res, hidePrices(req, [a])[0]);
}
export const availability = async (req: Request, res: Response) => {
  const q = req.valid.query;
  ok(res, await appts.availability(q.date, q.duration, (q.services ?? '').split(',').filter(Boolean), q.exclude));
};
export const createAppointment = async (req: Request, res: Response) => created(res, await appts.createAppointment(req.valid.body, req.user), 'Appointment booked');
export const updateAppointment = async (req: Request, res: Response) => ok(res, await appts.updateAppointment(req.valid.params.id, req.valid.body, req.user), 'Appointment saved');
export const reschedule = async (req: Request, res: Response) => ok(res, await appts.reschedule(req.valid.params.id, req.valid.body, req.user), 'Appointment rescheduled');
export const setStatus = async (req: Request, res: Response) => ok(res, await appts.changeStatus(req.valid.params.id, req.valid.body.status, req.valid.body.reason, req.user), `Appointment ${req.valid.body.status.toLowerCase()}`);

// ---- Visits ----
export async function listVisits(req: Request, res: Response) {
  const q = req.valid.query;
  const f: any = {};
  if (q.from || q.to) f.date = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
  for (const k of ['customer', 'status']) if (q[k]) f[k] = q[k];
  if (q.staff) f['services.staff'] = q.staff;
  if (q.unbilled) { f.invoice = null; f.status = { $ne: 'Cancelled' }; }
  if (!has(req.user, 'visits.view')) f['services.staff'] = await ownStaff(req);
  if (q.q) f.code = contains(q.q);
  const r = await paginate(Visit, f, q, { populate: [customerFields(req), staffPop, { path: 'invoice', select: 'number status' }, { path: 'appointment', select: 'code' }], sort: { startedAt: -1 }, sortable: ['date', 'billAmount'] });
  ok(res, hidePrices(req, r.items), 'OK', r.meta);
}
export async function getVisit(req: Request, res: Response) {
  const v = await Visit.findById(req.valid.params.id).populate([customerFields(req), staffPop, { path: 'invoice', select: 'number status total' }, { path: 'appointment', select: 'code start' }, { path: 'createdBy', select: 'name' }]).lean();
  if (!v) throw notFound('Visit');
  if (!has(req.user, 'visits.view')) { const me = await ownStaff(req); if (!v.services.some((s: any) => String(s.staff?._id) === me)) throw notFound('Visit'); }
  ok(res, hidePrices(req, [v])[0]);
}
export const createVisit = async (req: Request, res: Response) => created(res, await visits.createWalkIn(req.valid.body, req.user), 'Walk-in visit started');
export const updateVisit = async (req: Request, res: Response) => ok(res, await visits.updateVisit(req.valid.params.id, req.valid.body, req.user), 'Visit saved');
export async function lineStatus(req: Request, res: Response) {
  const own = has(req.user, 'visits.edit') ? undefined : await ownStaff(req);
  ok(res, await visits.setLineStatus(req.valid.params.id, String(req.params.line), req.valid.body.status, req.user, own), 'Progress saved');
}
export const completeVisit = async (req: Request, res: Response) => ok(res, await visits.complete(req.valid.params.id, req.user), 'Visit completed');
export const cancelVisit = async (req: Request, res: Response) => ok(res, await visits.cancelVisit(req.valid.params.id, req.valid.body.reason, req.user), 'Visit cancelled');
