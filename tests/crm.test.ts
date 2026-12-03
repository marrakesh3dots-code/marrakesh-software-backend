import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Customer, Lead, LeadActivity, LoyaltyTransaction, Notification } from '../src/models';
import { normalizePhone } from '../src/utils/phone';
import { toCsv } from '../src/utils/csv';
import { app, as, bill, type Client, customer, fixtures, key, newPhone, start, stop } from './helpers';

let c: Client; let fx: Awaited<ReturnType<typeof fixtures>>;
beforeAll(async () => { await start(); c = await as('Super Admin'); fx = await fixtures(); });
afterAll(stop);
const enquire = (body: any, k = 'test-enquiry-key-0123456789abcdef') => request(app).post('/api/v1/public/enquiries').set('X-Api-Key', k).send(body);

describe('phones', () => {
  it.each([['98765 43210', '+919876543210'], ['09876543210', '+919876543210'], ['+91-98765-43210', '+919876543210'], ['919876543210', '+919876543210'], ['+971501234567', '+971501234567'], ['12345', null], ['+91 12345 67890', null], ['', null]])('%s', (a, b) => expect(normalizePhone(a)).toBe(b));
});

describe('website enquiries', () => {
  it('needs the key', async () => {
    expect((await enquire({ name: 'A', phone: '9876543210' }, 'wrong')).status).toBe(401);
    expect((await request(app).post('/api/v1/public/enquiries').send({})).status).toBe(401);
  });
  it('validates', async () => {
    const r = await enquire({ name: '', phone: '123' });
    expect(r.status).toBe(422);
    expect(Object.keys(r.body.details)).toEqual(expect.arrayContaining(['name', 'phone']));
  });
  it('creates a lead, matches the service and notifies staff', async () => {
    const phone = newPhone();
    const r = await enquire({ name: 'Web Visitor', phone, service: 'papaya', message: 'Hello', source: 'website' });
    expect(r.status).toBe(201);
    const lead = await Lead.findOne({ phone: `+91${phone}` });
    expect(lead).toMatchObject({ source: 'Website', status: 'New', interestedService: 'Papaya Facial' });
    expect(await Notification.countDocuments({ type: 'enquiry' })).toBeGreaterThan(0);
  });
  it('folds repeats into the open lead', async () => {
    const phone = newPhone();
    for (const m of ['one', 'one', 'two']) await enquire({ name: 'Rep', phone, message: m });
    const leads = await Lead.find({ phone: `+91${phone}` });
    expect(leads).toHaveLength(1);
    expect(await LeadActivity.countDocuments({ lead: leads[0]._id, type: 'enquiry' })).toBe(2);
  });
  it('links an existing customer without revealing that publicly', async () => {
    const cust = await customer(c);
    const r = await enquire({ name: 'Known', phone: cust.phone, message: 'hi' });
    expect(JSON.stringify(r.body)).not.toMatch(/customer/i);
    expect(String((await Lead.findOne({ phone: cust.phone })).customer)).toBe(cust._id);
  });
  it('drops honeypot and link spam silently', async () => {
    const before = await Lead.countDocuments();
    expect((await enquire({ name: 'Bot', phone: newPhone(), company: 'x' })).status).toBe(201);
    expect((await enquire({ name: 'Bot', phone: newPhone(), message: 'http://a http://b http://c' })).status).toBe(201);
    expect(await Lead.countDocuments()).toBe(before);
  });
});

describe('leads', () => {
  it('tracks status, contact attempts, follow-ups and lost reasons', async () => {
    const l = (await c.post('/leads', { name: 'L', phone: newPhone(), source: 'Instagram' })).body.data;
    expect(l.code).toMatch(/^LEAD-/);
    const r = await c.post(`/leads/${l._id}/contact`, { channel: 'Phone', outcome: 'Spoke', note: 'Keen', followUpDate: '2030-01-01' });
    expect(r.body.data).toMatchObject({ status: 'Contacted', followUpDate: '2030-01-01', contactAttempts: 1 });
    expect((await c.patch(`/leads/${l._id}`, { status: 'Lost' })).status).toBe(422);
    expect((await c.patch(`/leads/${l._id}`, { status: 'Converted' })).status).toBe(422);
    expect((await c.patch(`/leads/${l._id}`, { status: 'Lost', lostReason: 'Price' })).status).toBe(200);
    const full = (await c.get(`/leads/${l._id}`)).body.data;
    expect(full.activities.map((a: any) => a.type)).toEqual(expect.arrayContaining(['created', 'contact', 'status', 'follow-up']));
  });
  it('converts without duplicating customers, even concurrently', async () => {
    const phone = newPhone();
    const ids = [];
    for (let i = 0; i < 3; i++) ids.push((await c.post('/leads', { name: 'Dup', phone })).body.data._id);
    const rs = await Promise.all(ids.map((i) => c.post(`/leads/${i}/convert`)));
    expect(rs.every((r) => r.status === 200)).toBe(true);
    expect(await Customer.countDocuments({ phone: `+91${phone}` })).toBe(1);
  });
  it('becomes converted only when a bill is paid', async () => {
    const l = (await c.post('/leads', { name: 'Pay', phone: newPhone() })).body.data;
    const cust = (await c.post(`/leads/${l._id}/convert`)).body.data.customer;
    expect((await c.get(`/leads/${l._id}`)).body.data.status).toBe('Interested');
    const r = await c.post('/invoices', bill(cust, [{ service: fx.cut._id, staff: fx.anu._id }]));
    expect((await c.get(`/leads/${l._id}`)).body.data.status).toBe('Interested');
    await c.post('/payments', { invoice: r.body.data._id, payments: [{ method: 'Cash', amount: 50000 }], idempotencyKey: key() });
    expect((await c.get(`/leads/${l._id}`)).body.data).toMatchObject({ status: 'Converted', convertedAmount: 50000 });
  });
});

describe('customers', () => {
  it('refuses a duplicate mobile in any format', async () => {
    const phone = newPhone();
    const a = await customer(c, { phone });
    const r = await c.post('/customers', { name: 'Other', phone: `+91 ${phone}` });
    expect(r.status).toBe(409);
    expect(r.body.details.existing._id).toBe(a._id);
  });
  it('finds by name, digits and ID', async () => {
    const a = await customer(c, { name: 'Zubaida Unique' });
    for (const q of ['zubaida', a.phone.slice(-6), a.code]) expect((await c.get(`/customers/search?q=${encodeURIComponent(q)}`)).body.data.map((x: any) => x._id), q).toContain(a._id);
    expect((await c.get('/customers/search?q=.*')).body.data).toHaveLength(0);
  });
  it('clears optional fields', async () => {
    const a = await customer(c, { email: 'a@b.co', birthday: '1990-05-06' });
    const r = await c.patch(`/customers/${a._id}`, { email: '', birthday: '' });
    expect(r.body.data).toMatchObject({ email: null, birthday: null, birthdayMD: null });
  });
  it('merges everything, keeps the ledger sum and audits it', async () => {
    const a = await customer(c); const b = await customer(c);
    await c.post('/loyalty/adjust', { customer: a._id, points: 30, reason: 'x', idempotencyKey: key() });
    await c.post('/loyalty/adjust', { customer: b._id, points: 12, reason: 'x', idempotencyKey: key() });
    await c.post('/invoices', bill(a, [{ service: fx.cut._id, staff: fx.anu._id }]));
    expect((await c.post('/customers/merge', { source: a._id, target: b._id, reason: 'Same person' })).status).toBe(200);
    const t = (await c.get(`/customers/${b._id}`)).body.data;
    expect(t.stats).toMatchObject({ points: 42, visits: 1 });
    expect((await LoyaltyTransaction.find({ customer: b._id })).reduce((n: number, x: any) => n + x.points, 0)).toBe(42);
    expect((await Customer.findById(a._id)).status).toBe('Merged');
    expect((await c.get(`/invoices?customer=${b._id}`)).body.meta.total).toBe(1);
    expect((await c.post('/customers', { name: 'Again', phone: a.phone })).status).toBe(201);
  });
  it('builds a timeline and exports with an audit entry', async () => {
    const a = await customer(c);
    await c.post(`/customers/${a._id}/notes`, { text: 'Likes mornings' });
    await c.post('/invoices', bill(a, [{ service: fx.cut._id, staff: fx.anu._id }], { payments: [{ method: 'UPI', amount: 50000 }] }));
    const types = (await c.get(`/customers/${a._id}/timeline`)).body.data.map((e: any) => e.type);
    expect(types).toEqual(expect.arrayContaining(['registration', 'note', 'invoice', 'payment', 'visit']));
    expect((await c.get('/customers/export')).headers['content-type']).toMatch(/csv/);
    expect((await c.get('/audit-logs?q=exported')).body.meta.total).toBe(1);
  });
  it('neutralises spreadsheet formulas', () => expect(toCsv(['a'], [['=1+1'], ['x"y']])).toContain(`'=1+1\r\n"x""y"`));
});

describe('retention', () => {
  it('previews, records opened and confirmed separately, and respects opt-outs', async () => {
    const a = await customer(c, { name: 'Meera Nair', marketingConsent: 'Opted In' });
    const r = await c.post('/messages/prepare', { customer: a._id, body: 'Hi {{customer_name}} from {{salon_name}}', save: true });
    expect(r.body.data.text).toBe('Hi Meera from Marrakesh Family Salon');
    expect(r.body.data.link).toContain(`wa.me/${a.phone.slice(1)}`);
    const id = r.body.data.log._id;
    expect(r.body.data.log.status).toBe('Prepared');
    expect((await c.post(`/messages/${id}/status`, { status: 'WhatsApp Opened' })).body.data.status).toBe('WhatsApp Opened');
    expect((await c.post(`/messages/${id}/status`, { status: 'Manually Confirmed Sent' })).body.data.status).toBe('Manually Confirmed Sent');
    expect((await c.post(`/messages/${id}/status`, { status: 'WhatsApp Opened' })).body.data.status).toBe('Manually Confirmed Sent');
    await c.patch(`/customers/${a._id}`, { marketingConsent: 'Opted Out' });
    expect((await c.post('/messages/prepare', { customer: a._id, body: 'Offer' })).body.code).toBe('CONSENT');
  });
  it('segments by configured thresholds', async () => {
    const a = await customer(c);
    await Customer.updateOne({ _id: a._id }, { lastVisitAt: new Date(Date.now() - 45 * 86400000), visitCount: 1 });
    const inSeg = async (s: string) => (await c.get(`/retention/customers?segment=${s}&limit=200`)).body.data.some((x: any) => x._id === a._id);
    expect(await inSeg('inactive1')).toBe(true);
    expect(await inSeg('inactive2')).toBe(false);
    const s = (await c.get('/settings')).body.data.retention;
    expect((await c.put('/settings/retention', { ...s, inactive1: 10, inactive2: 40 })).status).toBe(200);
    expect(await inSeg('inactive1')).toBe(false);
    expect(await inSeg('inactive2')).toBe(true);
    expect((await c.get('/retention/segments')).body.data).toHaveProperty('birthday');
  });
  it('rejects unknown template variables', async () => {
    expect((await c.post('/templates', { name: 'Bad', body: 'Hi {{nope}}', category: 'Service' })).status).toBe(400);
  });
});
