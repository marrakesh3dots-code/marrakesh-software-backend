import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Appointment, Staff, Visit } from '../src/models';
import { addDays, fromIst, istDate, weekday } from '../src/utils/dates';
import { as, type Client, customer, fixtures, start, stop, tomorrow, week } from './helpers';

let c: Client; let fx: Awaited<ReturnType<typeof fixtures>>; let cust: any;
beforeAll(async () => { await start(); c = await as('Super Admin'); fx = await fixtures(); cust = await customer(c); });
afterAll(stop);
const book = (time: string, o: any = {}) => c.post('/appointments', { customer: cust._id, date: tomorrow(), time, services: [{ service: fx.cut._id, staff: fx.anu._id }], ...o });
/** Moves a booking to start a minute ago so day-of actions are allowed, whatever the clock says. */
const toNow = async (id: string) => {
  const a = await Appointment.findById(id);
  const s = new Date(Date.now() - 60_000);
  a.set({ date: istDate(), start: s, end: new Date(+s + 1_800_000) });
  for (const l of a.services) { l.start = s; l.end = new Date(+s + 1_800_000); }
  await a.save();
};

describe('conflicts', () => {
  it('books, then refuses overlaps for the same person only', async () => {
    expect((await book('10:00')).status).toBe(201);
    const r = await book('10:15');
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('STAFF_CONFLICT');
    expect((await book('10:30')).status).toBe(201);
    expect((await book('10:15', { services: [{ service: fx.cut._id, staff: fx.bina._id }] })).status).toBe(201);
  });
  it('lets exactly one of many simultaneous bookings win', async () => {
    const rs = await Promise.all(Array.from({ length: 8 }, () => book('12:00')));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 409)).toHaveLength(7);
  });
  it('chains several services across staff', async () => {
    const r = await book('14:00', { services: [{ service: fx.cut._id, staff: fx.anu._id }, { service: fx.facial._id, staff: fx.bina._id }] });
    expect(r.status).toBe(201);
    expect(r.body.data.services[1].start).toBe(r.body.data.services[0].end);
    expect((await book('14:40', { services: [{ service: fx.cut._id, staff: fx.bina._id }] })).status).toBe(409);
    expect((await book('14:40')).status).toBe(201);
  });
  it('refuses one person in two places within a booking', async () => {
    expect((await book('16:00', { services: [{ service: fx.cut._id, staff: fx.anu._id, start: '16:00' }, { service: fx.cut._id, staff: fx.anu._id, start: '16:10' }] })).body.code).toBe('STAFF_CONFLICT');
  });
  it('honours the buffer', async () => {
    const s = (await c.get('/settings')).body.data.appointment;
    await c.put('/settings/appointment', { ...s, bufferMinutes: 15 });
    expect((await book('17:00')).status).toBe(201);
    expect((await book('17:30')).status).toBe(409);
    expect((await book('17:45')).status).toBe(201);
    await c.put('/settings/appointment', s);
  });
  it('frees the slot on cancellation, with a reason', async () => {
    const a = (await book('19:00')).body.data;
    expect((await c.post(`/appointments/${a._id}/status`, { status: 'Cancelled' })).status).toBe(422);
    expect((await c.post(`/appointments/${a._id}/status`, { status: 'Cancelled', reason: 'Unwell' })).status).toBe(200);
    expect((await book('19:00')).status).toBe(201);
    expect((await c.post(`/appointments/${a._id}/status`, { status: 'Confirmed' })).status).toBe(409);
  });
});

describe('availability rules', () => {
  it('enforces hours, weekly holidays, leave, eligibility and status', async () => {
    const d = tomorrow();
    const off = await fx.mk('Off', { workingHours: week().map((w) => ({ ...w, off: w.day === weekday(d) })) });
    const late = await fx.mk('Late', { workingHours: week('13:00', '17:00') });
    const away = await fx.mk('Away', { leaves: [{ from: d, to: d }] });
    const limited = await fx.mk('Limited', { allServices: false, services: [fx.facial._id] });
    const gone = await fx.mk('Gone', { status: 'Inactive' });
    const t = (s: any, time = '11:00') => book(time, { services: [{ service: fx.cut._id, staff: s._id }] });
    for (const [s, code] of [[off, 'STAFF_UNAVAILABLE'], [late, 'STAFF_UNAVAILABLE'], [away, 'STAFF_UNAVAILABLE'], [limited, 'STAFF_NOT_ELIGIBLE'], [gone, 'STAFF_UNAVAILABLE']] as const) expect((await t(s)).body.code, s.name).toBe(code);
    expect((await t(late, '16:45')).status).toBe(409);
    expect((await t(late, '16:30')).status).toBe(201);
  });
  it('refuses the past, closed hours and far future', async () => {
    expect((await book('10:00', { date: addDays(istDate(), -1) })).status).toBe(422);
    expect((await book('08:00')).status).toBe(422);
    expect((await book('20:45')).status).toBe(422);
    expect((await book('10:00', { date: addDays(istDate(), 400) })).status).toBe(422);
  });
  it('lists free slots', async () => {
    const d = addDays(istDate(), 3);
    await book('10:00', { date: d });
    const r = (await c.get(`/appointments/availability?date=${d}&duration=30&services=${fx.cut._id}`)).body.data;
    const anu = r.staff.find((s: any) => s._id === String(fx.anu._id));
    expect(anu.slots).toContain('09:30');
    expect(anu.slots).not.toContain('09:45');
    expect(anu.slots).not.toContain('10:15');
    expect(anu.slots).toContain('10:30');
  });
});

describe('lifecycle', () => {
  it('reschedules in place and rechecks conflicts', async () => {
    const d = addDays(istDate(), 4);
    const a = (await book('10:00', { date: d })).body.data; const b = (await book('11:00', { date: d })).body.data;
    expect((await c.post(`/appointments/${b._id}/reschedule`, { date: d, time: '10:15' })).status).toBe(409);
    const r = await c.post(`/appointments/${a._id}/reschedule`, { date: d, time: '15:00', reason: 'Asked' });
    expect(r.body.data.status).toBe('Rescheduled');
    expect(new Date(r.body.data.start)).toEqual(fromIst(d, '15:00'));
  });
  it('creates one visit on check-in however often it is repeated', async () => {
    const a = (await book('10:00', { date: addDays(istDate(), 5) })).body.data;
    expect((await c.post(`/appointments/${a._id}/status`, { status: 'Checked In' })).status).toBe(400);
    await toNow(a._id);
    const rs = await Promise.all([1, 2, 3].map(() => c.post(`/appointments/${a._id}/status`, { status: 'Checked In' })));
    expect(rs.some((r) => r.status === 200)).toBe(true);
    expect(await Visit.countDocuments({ appointment: a._id })).toBe(1);
    await c.post(`/appointments/${a._id}/status`, { status: 'In Progress' });
    await c.post(`/appointments/${a._id}/status`, { status: 'Completed' });
    await c.post(`/appointments/${a._id}/status`, { status: 'Completed' });
    expect(await Visit.countDocuments({ appointment: a._id })).toBe(1);
    expect((await Visit.findOne({ appointment: a._id })).status).toBe('Completed');
    await expect(Visit.create({ code: 'X1', customer: cust._id, appointment: a._id, date: istDate() })).rejects.toThrow(/E11000/);
  });
  it('marks a no-show only after the time', async () => {
    const a = (await book('10:00', { date: addDays(istDate(), 6) })).body.data;
    expect((await c.post(`/appointments/${a._id}/status`, { status: 'No Show' })).status).toBe(400);
    await toNow(a._id);
    expect((await c.post(`/appointments/${a._id}/status`, { status: 'No Show' })).status).toBe(200);
  });
  it('allows one open walk-in visit per customer per day', async () => {
    const w = await customer(c);
    const rs = await Promise.all([1, 2, 3].map(() => c.post('/visits', { customer: w._id, services: [{ service: fx.cut._id, staff: fx.anu._id }] })));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    expect(rs.filter((r) => r.body.code === 'VISIT_OPEN')).toHaveLength(2);
  });
});

describe('salon staff scope', () => {
  it('sees and updates only own work, without contact details or prices', async () => {
    const s = await as('Salon Staff');
    const me = await fx.mk('Me'); await Staff.updateOne({ _id: me._id }, { user: s.user._id });
    const w = await customer(c);
    const v = (await c.post('/visits', { customer: w._id, services: [{ service: fx.cut._id, staff: me._id }, { service: fx.facial._id, staff: fx.anu._id }] })).body.data;
    const other = await customer(c);
    await c.post('/visits', { customer: other._id, services: [{ service: fx.cut._id, staff: fx.anu._id }] });
    const list = (await s.get('/visits')).body.data;
    expect(list).toHaveLength(1);
    expect(list[0].customer.phone).toBeUndefined();
    expect(list[0].services[0].price).toBeUndefined();
    expect((await s.post(`/visits/${v._id}/lines/${v.services[0]._id}/status`, { status: 'Completed' })).status).toBe(200);
    expect((await s.post(`/visits/${v._id}/lines/${v.services[1]._id}/status`, { status: 'Completed' })).status).toBe(403);
    expect((await s.post(`/visits/${v._id}/complete`)).status).toBe(403);
    expect((await s.post('/appointments', {})).status).toBe(403);
  });
});
