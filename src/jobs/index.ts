import { APPT_UPCOMING, OPEN_LEAD_STATUSES, SALE_STATUSES } from '../constants/enums';
import { logger } from '../config/logger';
import { Appointment, Customer, Invoice, JobRun, Lead, Staff, Task } from '../models';
import { expireAll } from '../services/loyalty';
import { notifyPermission, notifyUsers } from '../services/notifications';
import { getSettings } from '../services/settings';
import { DAY, istDate, istTime, range, showTime } from '../utils/dates';

/** Claims a run by key, so several server instances never repeat a job. */
async function once(key: string, fn: () => Promise<unknown>) {
  try { await JobRun.create({ _id: key }); } catch (e: any) { if (e?.code === 11000) return; throw e; }
  await fn();
}

export async function reminders() {
  const s = await getSettings();
  if (!s.appointment.reminderMinutes) return;
  const now = Date.now();
  const due = await Appointment.find({ status: { $in: APPT_UPCOMING }, reminderSentAt: null, start: { $gt: new Date(now), $lte: new Date(now + s.appointment.reminderMinutes * 60_000) } }).lean();
  for (const a of due) {
    const r = await Appointment.updateOne({ _id: a._id, reminderSentAt: null }, { reminderSentAt: new Date() });
    if (!r.modifiedCount) continue;
    const note = { type: 'reminder', title: 'Upcoming appointment', body: `${a.code} at ${showTime(a.start)}`, link: `/appointments?id=${a._id}` };
    await notifyPermission('appointments.edit', note);
    await notifyUsers(await Staff.find({ _id: { $in: a.services.map((l: any) => l.staff).filter(Boolean) }, user: { $ne: null } }).distinct('user'), note);
  }
}
async function followUps() {
  const today = istDate();
  const [leads, tasks] = await Promise.all([Lead.find({ archived: false, status: { $in: OPEN_LEAD_STATUSES }, followUpDate: { $gt: '', $lte: today } }).select('assignedTo').lean(), Task.find({ status: 'Open', dueDate: { $lte: today } }).select('assignedTo').lean()]);
  const n = leads.length + tasks.length;
  if (!n) return;
  await notifyPermission('leads.edit', { type: 'followup', title: 'Follow-ups due', body: `${n} follow-up${n > 1 ? 's' : ''} due today or earlier`, link: '/retention?tab=follow-ups' });
}
async function summary() {
  const r = range(istDate(), istDate());
  const [bills, appts] = await Promise.all([Invoice.countDocuments({ status: { $in: SALE_STATUSES }, date: { $gte: r.from, $lt: r.to } }), Appointment.countDocuments({ date: r.fromDate, status: 'Completed' })]);
  await notifyPermission('reports.view', { type: 'summary', title: 'Daily summary ready', body: `${appts} appointments completed, ${bills} bills`, link: '/dashboard' });
}
export async function tagInactive() {
  const s = await getSettings();
  await Customer.updateMany({ status: 'Active', tags: { $ne: 'Inactive' }, lastVisitAt: { $lt: new Date(Date.now() - s.retention.inactive3 * DAY) } }, { $addToSet: { tags: 'Inactive' } });
}

export function startJobs() {
  const tick = async () => {
    const day = istDate(); const time = istTime(new Date());
    const run = async (name: string, fn: () => Promise<unknown>) => { try { await fn(); } catch (err) { logger.error({ err, job: name }, 'Job failed'); } };
    await run('reminders', reminders);
    if (time >= '02:00') { await run('expiry', () => once(`expiry:${day}`, () => expireAll())); await run('inactive', () => once(`inactive:${day}`, tagInactive)); }
    if (time >= '09:00') await run('followups', () => once(`followups:${day}`, followUps));
    if (time >= '21:30') await run('summary', () => once(`summary:${day}`, summary));
  };
  const h = setInterval(() => void tick(), 60_000);
  h.unref();
  void tick();
  return () => clearInterval(h);
}
