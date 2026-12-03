import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { AuditLog, Customer, Invoice, LoyaltyTransaction, Payment, Service, TaxConfig, Visit } from '../src/models';
import { allocate, calculate } from '../src/services/calc';
import { expireAll } from '../src/services/loyalty';
import { app, as, bill, type Client, customer, fixtures, key, start, stop } from './helpers';

let c: Client; let fx: Awaited<ReturnType<typeof fixtures>>;
beforeAll(async () => { await start(); c = await as('Super Admin'); fx = await fixtures(); });
afterAll(stop);
const cut = (o: any = {}) => ({ service: fx.cut._id, staff: fx.anu._id, ...o });
const facial = (o: any = {}) => ({ service: fx.facial._id, staff: fx.bina._id, ...o });
const set = async (g: string, patch: any) => { const s = (await c.get('/settings')).body.data[g]; const r = await c.put(`/settings/${g}`, { ...s, ...patch }); if (r.status !== 200) throw new Error(JSON.stringify(r.body)); };
const ledger = async (id: string) => (await LoyaltyTransaction.find({ customer: id })).reduce((n: number, t: any) => n + t.points, 0);
const balance = async (id: string) => { const b = (await Customer.findById(id)).loyaltyBalance; expect(await ledger(id)).toBe(b); return b; };

describe('arithmetic', () => {
  const gst = (rate: number, inclusive = false) => ({ name: 'GST', rate, inclusive });
  const run = (lines: any[], o: any = {}) => calculate({ lines, billDiscount: 0, loyaltyDiscount: 0, presentation: 'CGST_SGST', roundToRupee: false, ...o });
  it('adds exclusive tax and splits it without losing a paisa', () => {
    const r = run([{ unitPrice: 33333, qty: 1, discount: 0, tax: gst(5) }]);
    expect(r).toMatchObject({ taxable: 33333, tax: 1667, total: 35000 });
    expect(r.taxBreakup[0].components.map((x) => x.amount)).toEqual([834, 833]);
  });
  it('extracts inclusive tax and keeps the price', () => expect(run([{ unitPrice: 118000, qty: 1, discount: 0, tax: gst(18, true) }])).toMatchObject({ taxable: 100000, tax: 18000, total: 118000 }));
  it('supports IGST and fractional rates', () => {
    const r = run([{ unitPrice: 100000, qty: 1, discount: 0, tax: gst(2.5) }], { presentation: 'IGST' });
    expect(r.taxBreakup[0].components).toEqual([{ label: 'IGST', rate: 2.5, amount: 2500 }]);
  });
  it('rounds to the rupee and records the difference', () => expect(run([{ unitPrice: 10049, qty: 1, discount: 0, tax: null }], { roundToRupee: true })).toMatchObject({ total: 10000, roundOff: -49 }));
  it('allocates exactly, for many random cases', () => {
    for (let i = 0; i < 500; i++) {
      const w = Array.from({ length: 1 + (i % 6) }, (_, k) => (i * 7919 + k * 104729) % 9973);
      const t = w.reduce((a, b) => a + b, 0); const amt = t ? (i * 31337) % (t + 1) : 0;
      const a = allocate(amt, w);
      expect(a.reduce((x, y) => x + y, 0)).toBe(t ? amt : 0);
      a.forEach((x, k) => expect(x).toBeLessThanOrEqual(w[k]));
    }
  });
  it('keeps every invoice identity', () => {
    const r = run([{ unitPrice: 33333, qty: 3, discount: 1111, tax: gst(18) }, { unitPrice: 4999, qty: 1, discount: 0, tax: gst(5, true) }, { unitPrice: 777, qty: 2, discount: 0, tax: null }], { billDiscount: 1003, loyaltyDiscount: 999, roundToRupee: true });
    expect(r.subtotal - r.itemDiscount - r.billDiscount - r.loyaltyDiscount).toBe(r.lines.reduce((a, l) => a + l.net, 0));
    expect(r.taxable + r.tax + r.roundOff).toBe(r.total);
    expect(r.taxBreakup.flatMap((b) => b.components).reduce((a, x) => a + x.amount, 0)).toBe(r.tax);
  });
});

describe('invoices', () => {
  it('computes from the catalogue and ignores totals from the client', async () => {
    const cust = await customer(c);
    const r = await c.post('/invoices', { ...bill(cust, [cut({ qty: 2 }), facial()]), total: 1, unitPrice: 1 });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ subtotal: 220000, total: 220000, balance: 220000, status: 'Issued' });
    expect(r.body.data.number).toMatch(/^MFS\/\d\d-\d\d\/\d{5}$/);
    const v = await Visit.findById(r.body.data.visit);
    expect(v).toMatchObject({ status: 'Completed', billAmount: 220000, paymentStatus: 'Issued' });
    expect(v.services.map((s: any) => String(s.staff))).toEqual([String(fx.anu._id), String(fx.bina._id)]);
  });
  it('is idempotent, sequentially and concurrently', async () => {
    const cust = await customer(c);
    const b = bill(cust, [cut()], { payments: [{ method: 'Cash', amount: 50000 }] });
    const rs = await Promise.all(Array.from({ length: 5 }, () => c.post('/invoices', b)));
    rs.push(await c.post('/invoices', b));
    expect(new Set(rs.map((r) => r.body.data?._id)).size).toBe(1);
    expect(await Invoice.countDocuments({ customer: cust._id })).toBe(1);
    expect(await Payment.countDocuments({ customer: cust._id })).toBe(1);
    expect(await Visit.countDocuments({ customer: cust._id })).toBe(1);
  });
  it('numbers concurrent invoices uniquely and without gaps', async () => {
    const custs = await Promise.all(Array.from({ length: 6 }, () => customer(c)));
    const rs = await Promise.all(custs.map((x) => c.post('/invoices', bill(x, [cut()]))));
    await c.post('/invoices', bill(custs[0], [cut({ staff: undefined })])); // rejected: must not use a number
    const after = await c.post('/invoices', bill(await customer(c), [cut()]));
    const seq = [...rs, after].map((r) => Number(r.body.data.number.split('/')[2])).sort((a, b) => a - b);
    expect(seq[6] - seq[0]).toBe(6);
    expect(new Set(seq).size).toBe(7);
  });
  it('requires staff, a price and eligibility', async () => {
    const cust = await customer(c);
    expect((await c.post('/invoices', bill(cust, [cut({ staff: undefined })]))).status).toBe(422);
    const unpriced = await Service.create({ name: 'Unpriced', category: fx.category._id });
    expect((await c.post('/invoices', bill(cust, [{ service: unpriced._id, staff: fx.anu._id }]))).status).toBe(422);
    expect((await c.post('/invoices', bill(cust, [{ service: unpriced._id, staff: fx.anu._id, price: 70000 }]))).status).toBe(422);
    expect((await c.post('/invoices', bill(cust, [{ service: unpriced._id, staff: fx.anu._id, price: 70000, overrideReason: 'Quoted' }]))).body.data.total).toBe(70000);
    const rec = await as('Receptionist');
    expect((await rec.post('/invoices', bill(cust, [cut({ price: 1, overrideReason: 'x' })]))).status).toBe(403);
  });
  it('limits discounts by permission and needs a reason', async () => {
    const cust = await customer(c); const rec = await as('Receptionist');
    expect((await rec.post('/invoices', bill(cust, [cut()], { discountType: 'percent', discountValue: 11, discountReason: 'x' }))).status).toBe(422);
    expect((await rec.post('/invoices', bill(cust, [cut({ discountValue: 6000 })], { discountReason: 'x' }))).status).toBe(422);
    expect((await rec.post('/invoices', bill(cust, [cut()], { discountType: 'percent', discountValue: 10 }))).status).toBe(422);
    expect((await rec.post('/invoices', bill(cust, [cut()], { discountType: 'percent', discountValue: 10, discountReason: 'Festival' }))).body.data.total).toBe(45000);
    expect((await c.post('/invoices', bill(cust, [cut()], { discountValue: 50001, discountReason: 'x' }))).status).toBe(422);
    expect(await AuditLog.countDocuments({ action: 'discount.applied' })).toBe(1);
  });
  it('freezes price, name and tax on issued invoices', async () => {
    const t = (await c.post('/taxes', { name: 'GST test', sac: '999721', inclusive: false, rates: [{ rate: 18, effectiveFrom: '2020-01-01' }, { rate: 99, effectiveFrom: '2999-01-01' }] })).body.data;
    await c.put(`/taxes/${t._id}/services`, { services: [fx.facial._id] });
    await set('tax', { enabled: true, registrationNumber: 'TEST-GSTIN' });
    const cust = await customer(c);
    const id = (await c.post('/invoices', bill(cust, [facial(), cut()]))).body.data._id;
    await Service.updateOne({ _id: fx.facial._id }, { price: 999999, name: 'Renamed' });
    await TaxConfig.updateOne({ _id: t._id }, { rates: [{ rate: 5, effectiveFrom: '2020-01-01' }] });
    const i = (await c.get(`/invoices/${id}`)).body.data;
    expect(i.items[0]).toMatchObject({ description: 'Test Facial', unitPrice: 120000, tax: 21600, taxSnapshot: { rate: 18, sac: '999721', inclusive: false } });
    expect(i.items[1].taxSnapshot).toBeUndefined();
    expect(i).toMatchObject({ taxable: 170000, tax: 21600, total: 191600 });
    expect(i.taxBreakup[0].components.map((x: any) => [x.label, x.rate, x.amount])).toEqual([['CGST', 9, 10800], ['SGST', 9, 10800]]);
    await Service.updateOne({ _id: fx.facial._id }, { price: 120000, name: 'Test Facial' });
    await set('tax', { enabled: false });
  });
  it('applies promotions only while in force, and variants', async () => {
    const s = await Service.create({ name: 'Promo', category: fx.category._id, price: 100000, promoPrice: 80000, promoTo: '2020-01-01', variants: [{ name: 'Long hair', price: 150000 }] });
    const q = (o = {}) => c.post('/billing/quote', { items: [{ service: s._id, ...o }] });
    expect((await q()).body.data.totals.total).toBe(100000);
    await Service.updateOne({ _id: s._id }, { promoTo: '2999-01-01' });
    expect((await q()).body.data.totals.total).toBe(80000);
    expect((await q({ variant: s.variants[0]._id })).body.data.totals.total).toBe(150000);
  });
  it('bills a visit once, and steers to the open visit', async () => {
    const cust = await customer(c);
    const v = (await c.post('/visits', { customer: cust._id, services: [cut()] })).body.data;
    expect((await c.post('/invoices', bill(cust, [cut()]))).body.code).toBe('VISIT_OPEN');
    const rs = await Promise.all([1, 2, 3].map(() => c.post('/invoices', bill(cust, [cut()], { visit: v._id }))));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await Visit.countDocuments({ customer: cust._id })).toBe(1);
    const other = await customer(c);
    expect((await c.post('/invoices', bill(other, [cut()], { visit: v._id }))).status).toBe(404);
  });
  it('drafts have no number, and issuing one removes the draft', async () => {
    const cust = await customer(c);
    const d = (await c.post('/invoices/draft', { customer: cust._id, items: [cut()] })).body.data;
    expect(d.number).toBeUndefined();
    expect((await c.post('/payments', { invoice: d._id, payments: [{ method: 'Cash', amount: 1 }], idempotencyKey: key() })).status).toBe(404);
    expect((await c.post('/invoices', bill(cust, [cut()], { draft: d._id }))).status).toBe(201);
    expect(await Invoice.findById(d._id)).toBeNull();
  });
  it('renders PDFs, and shares by expiring token only', async () => {
    const cust = await customer(c, { name: 'ആമിന Beevi' });
    const id = (await c.post('/invoices', bill(cust, [cut()], { payments: [{ method: 'UPI', amount: 20000 }] }))).body.data._id;
    const pdf = await c.get(`/invoices/${id}/pdf`);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.body.subarray(0, 4).toString()).toBe('%PDF');
    const s = (await c.post(`/invoices/${id}/share`)).body.data;
    const token = s.url.split('/').pop();
    expect((await request(app).get(`/api/v1/public/invoices/${token}`)).status).toBe(200);
    expect((await request(app).get(`/api/v1/public/invoices/${'a'.repeat(32)}`)).status).toBe(404);
    await Invoice.updateOne({ _id: id }, { shareExpires: new Date(0) });
    expect((await request(app).get(`/api/v1/public/invoices/${token}`)).status).toBe(404);
  });
  it('cancels only unpaid invoices, keeps the record and frees the visit', async () => {
    const cust = await customer(c);
    const i = (await c.post('/invoices', bill(cust, [cut()]))).body.data;
    expect((await c.post(`/invoices/${i._id}/cancel`, {})).status).toBe(422);
    expect((await c.post(`/invoices/${i._id}/cancel`, { reason: 'Wrong service' })).body.data).toMatchObject({ status: 'Cancelled', number: i.number });
    expect((await c.post('/payments', { invoice: i._id, payments: [{ method: 'Cash', amount: 1 }], idempotencyKey: key() })).status).toBe(409);
    expect((await c.post('/invoices', bill(cust, [cut()], { visit: i.visit }))).status).toBe(201);
    const p = (await c.post('/invoices', bill(await customer(c), [cut()], { payments: [{ method: 'Cash', amount: 100 }] }))).body.data;
    expect((await c.post(`/invoices/${p._id}/cancel`, { reason: 'x' })).status).toBe(409);
  });
});

describe('payments and refunds', () => {
  it('handles partial, split and full payment, and refuses overpayment', async () => {
    const i = (await c.post('/invoices', bill(await customer(c), [cut()], { payments: [{ method: 'Cash', amount: 10000 }] }))).body.data;
    expect(i).toMatchObject({ status: 'Partially Paid', balance: 40000 });
    const pay = (payments: any[], k = key()) => c.post('/payments', { invoice: i._id, payments, idempotencyKey: k });
    expect((await pay([{ method: 'Cash', amount: 40001 }])).status).toBe(422);
    expect((await pay([{ method: 'UPI', amount: 25000, reference: 'U1' }, { method: 'Card', amount: 15000 }])).body.data).toMatchObject({ status: 'Paid', balance: 0, amountPaid: 50000 });
    expect((await pay([{ method: 'Cash', amount: 1 }])).status).toBe(409);
    const paid = await Payment.find({ invoice: i._id });
    expect(paid).toHaveLength(3);
    expect(paid.reduce((a: number, p: any) => a + p.amount, 0)).toBe(50000);
  });
  it('records a repeated or simultaneous payment once', async () => {
    const i = (await c.post('/invoices', bill(await customer(c), [cut()]))).body.data;
    const body = { invoice: i._id, payments: [{ method: 'Cash', amount: 20000 }], idempotencyKey: key() };
    await Promise.all(Array.from({ length: 5 }, () => c.post('/payments', body)));
    expect((await Invoice.findById(i._id)).amountPaid).toBe(20000);
    const rs = await Promise.all(Array.from({ length: 5 }, () => c.post('/payments', { ...body, payments: [{ method: 'Cash', amount: 20000 }], idempotencyKey: key() })));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    expect((await Invoice.findById(i._id))).toMatchObject({ amountPaid: 40000, balance: 10000 });
  });
  it('records refunds separately, capped and idempotent', async () => {
    const i = (await c.post('/invoices', bill(await customer(c), [cut()], { payments: [{ method: 'Card', amount: 50000 }] }))).body.data;
    const ref = (amount: number, k = key(), reason = 'Unhappy') => c.post(`/invoices/${i._id}/refund`, { amount, method: 'Card', reason, idempotencyKey: k });
    const k = key();
    expect((await ref(20000, k)).status).toBe(201);
    expect((await ref(20000, k)).status).toBe(200);
    expect((await Invoice.findById(i._id))).toMatchObject({ amountRefunded: 20000, status: 'Paid', amountPaid: 50000 });
    expect((await ref(30001)).status).toBe(422);
    expect((await ref(30000, key(), '')).status).toBe(422);
    expect((await ref(30000)).body.data.invoice.status).toBe('Refunded');
    const rec = await as('Receptionist');
    expect((await rec.post(`/invoices/${i._id}/refund`, { amount: 1, method: 'Cash', reason: 'x', idempotencyKey: key() })).status).toBe(403);
  });
  it('keeps financial history append-only', async () => {
    const p = await Payment.findOne();
    await expect(Payment.updateOne({ _id: p._id }, { amount: 1 })).rejects.toThrow(/cannot be changed/);
    await expect(Payment.deleteOne({ _id: p._id })).rejects.toThrow();
    p.amount = 1;
    await expect(p.save()).rejects.toThrow(/cannot be changed/);
    await expect(AuditLog.deleteMany({})).rejects.toThrow();
    await expect(LoyaltyTransaction.updateMany({}, { points: 1 })).rejects.toThrow();
    expect((await c.del('/audit-logs')).status).toBe(404);
  });
  it('reports staff revenue by line, net of refunds', async () => {
    const r = (await c.get('/reports/staff-performance')).body.data;
    expect(r.rows.find((x: any) => x.name === 'Bina').revenue).toBe(240000);
  });
});

describe('loyalty', () => {
  beforeAll(() => set('loyalty', { enabled: true, pointValue: 100, minRedeem: 5, maxRedeemPercent: 50 }));
  const fullBill = async (cust: any, items = [cut(), facial()]) => (await c.post('/invoices', bill(cust, items, { payments: [{ method: 'Cash', amount: items.length === 2 ? 170000 : 50000 }] }))).body.data;

  it('awards once, only when fully paid', async () => {
    const cust = await customer(c);
    const i = (await c.post('/invoices', bill(cust, [cut(), facial()], { payments: [{ method: 'Cash', amount: 100000 }] }))).body.data;
    expect(await balance(cust._id)).toBe(0);
    const body = { invoice: i._id, payments: [{ method: 'Cash', amount: 70000 }], idempotencyKey: key() };
    await Promise.all([c.post('/payments', body), c.post('/payments', body), c.post('/payments', body)]);
    expect(await balance(cust._id)).toBe(30);
    expect(await LoyaltyTransaction.countDocuments({ invoice: i._id, type: 'Earned' })).toBe(1);
  });
  it('redeems within limits and cannot double-spend', async () => {
    const cust = await customer(c);
    await fullBill(cust);
    expect((await c.post('/invoices', bill(cust, [cut()], { redeemPoints: 31 }))).status).toBe(422);
    expect((await c.post('/invoices', bill(cust, [cut()], { redeemPoints: 4 }))).status).toBe(422);
    const rs = await Promise.all([1, 2].map(() => c.post('/invoices', bill(cust, [cut()], { redeemPoints: 25 }))));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    expect(rs.find((r) => r.status === 201)!.body.data).toMatchObject({ loyaltyDiscount: 2500, total: 47500, pointsRedeemed: 25 });
    expect(await balance(cust._id)).toBe(5);
  });
  it('caps redemption by share of the bill', async () => {
    const cust = await customer(c);
    await c.post('/loyalty/adjust', { customer: cust._id, points: 1000, reason: 'Goodwill', idempotencyKey: key() });
    expect((await c.post('/billing/quote', { customer: cust._id, items: [cut()] })).body.data.redeem.max).toBe(250);
    expect((await c.post('/invoices', bill(cust, [cut()], { redeemPoints: 251 }))).status).toBe(422);
  });
  it('reverses earnings in proportion and returns redeemed points on full refund', async () => {
    const cust = await customer(c);
    const i = await fullBill(cust);
    const refund = (amount: number, id = i._id) => c.post(`/invoices/${id}/refund`, { amount, method: 'Cash', reason: 'r', idempotencyKey: key() });
    await refund(85000);
    expect(await balance(cust._id)).toBe(15);
    await refund(85000);
    expect(await balance(cust._id)).toBe(0);
    await c.post('/loyalty/adjust', { customer: cust._id, points: 20, reason: 'x', idempotencyKey: key() });
    const j = (await c.post('/invoices', bill(cust, [cut()], { redeemPoints: 20, payments: [{ method: 'Cash', amount: 48000 }] }))).body.data;
    expect(await balance(cust._id)).toBe(10);
    await refund(48000, j._id);
    expect(await balance(cust._id)).toBe(20);
  });
  it('returns points when an unpaid invoice is cancelled', async () => {
    const cust = await customer(c);
    await c.post('/loyalty/adjust', { customer: cust._id, points: 40, reason: 'x', idempotencyKey: key() });
    const i = (await c.post('/invoices', bill(cust, [cut()], { redeemPoints: 40 }))).body.data;
    expect(await balance(cust._id)).toBe(0);
    await c.post(`/invoices/${i._id}/cancel`, { reason: 'x' });
    await c.post(`/invoices/${i._id}/cancel`, { reason: 'x' });
    expect(await balance(cust._id)).toBe(40);
  });
  it('adjusts with reason, permission, idempotency and no overdraw', async () => {
    const cust = await customer(c); const k = key();
    const adj = (points: number, o = {}) => c.post('/loyalty/adjust', { customer: cust._id, points, reason: 'Fix', idempotencyKey: key(), ...o });
    await adj(10, { idempotencyKey: k }); await adj(10, { idempotencyKey: k });
    expect(await balance(cust._id)).toBe(10);
    expect((await adj(-11)).status).toBe(409);
    expect((await adj(5, { reason: '' })).status).toBe(422);
    const rec = await as('Receptionist');
    expect((await rec.post('/loyalty/adjust', { customer: cust._id, points: 1, reason: 'x', idempotencyKey: key() })).status).toBe(403);
  });
  it('expires unused points first in, first out', async () => {
    await set('loyalty', { expiryDays: 30 });
    const cust = await customer(c);
    await c.post('/loyalty/adjust', { customer: cust._id, points: 100, reason: 'x', idempotencyKey: key() });
    await c.post('/loyalty/adjust', { customer: cust._id, points: -40, reason: 'x', idempotencyKey: key() });
    const later = new Date(Date.now() + 31 * 86400000);
    await expireAll(later); await expireAll(later);
    expect(await balance(cust._id)).toBe(0);
    expect((await LoyaltyTransaction.find({ customer: cust._id, type: 'Expired' })).map((t: any) => t.points)).toEqual([-60]);
    await set('loyalty', { expiryDays: 0 });
  });
  it('can exclude discounted services', async () => {
    await set('loyalty', { earnOnDiscounted: false });
    const cust = await customer(c);
    await c.post('/invoices', bill(cust, [cut({ discountValue: 1000 }), facial()], { discountReason: 'x', payments: [{ method: 'Cash', amount: 169000 }] }));
    expect(await balance(cust._id)).toBe(20);
    await set('loyalty', { earnOnDiscounted: true });
  });
});

describe('reports, dashboard, settings', () => {
  it('runs and exports every report', async () => {
    const list = (await c.get('/reports')).body.data;
    expect(list.length).toBeGreaterThan(25);
    for (const r of list) {
      const x = await c.get(`/reports/${r.key}`);
      expect(x.status, r.key).toBe(200);
      for (const row of x.body.data.rows) for (const col of x.body.data.columns) expect(row, `${r.key}.${col.key}`).toHaveProperty(col.key);
      for (const t of ['csv', 'pdf']) expect((await c.get(`/reports/${r.key}/export?type=${t}`)).status, `${r.key} ${t}`).toBe(200);
    }
    expect(await AuditLog.countDocuments({ action: 'report.exported' })).toBe(list.length * 2);
  });
  it('dashboard equals the records', async () => {
    const d = (await c.get('/dashboard')).body.data;
    const inv = await Invoice.find({ status: { $in: ['Issued', 'Partially Paid', 'Paid', 'Refunded'] } });
    const { Refund } = await import('../src/models');
    const want = inv.reduce((a: number, i: any) => a + i.total, 0) - (await Refund.find()).reduce((a: number, r: any) => a + r.amount, 0);
    expect(d.kpis.salesToday).toBe(want);
    const b = await as('Marketing Staff');
    const m = (await b.get('/dashboard')).body.data;
    expect(m.kpis.salesToday).toBeNull();
    expect(m.payments).toBeNull();
  });
  it('lists payments with totals for a customer filter', async () => {
    const p = await Payment.findOne().lean();
    const r = await c.get(`/payments?customer=${p.customer}`);
    expect(r.body.meta.totals.length).toBeGreaterThan(0);
  });
  it('validates settings and keeps GST number length', async () => {
    const s = (await c.get('/settings')).body.data;
    expect((await c.put('/settings/invoice', { ...s.invoice, prefix: 'TOOLONG' })).status).toBe(422);
    expect((await c.put('/settings/invoice', { ...s.invoice, prefix: 'ABCDE', digits: 6 })).status).toBe(422);
    expect((await c.put('/settings/nope', {})).status).toBe(404);
  });
  it('has no inventory routes or collections', async () => {
    for (const u of ['/products', '/inventory', '/suppliers', '/purchases', '/stock']) expect((await c.get(u)).status).toBe(404);
    const names = (await Invoice.db.db!.listCollections().toArray()).map((x) => x.name).join();
    expect(names).not.toMatch(/product|supplier|purchase|inventory|stock/i);
  });
  it('accepts real images only', async () => {
    const sharp = (await import('sharp')).default;
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#174C3C' } }).png().toBuffer();
    const up = (buf: Buffer, name: string) => request(app).post('/api/v1/files').set('Cookie', c.cookie).set('X-Requested-With', 'marrakesh-erp').attach('file', buf, name);
    const r = await up(png, 'a.png');
    expect(r.status).toBe(201);
    expect((await c.get(`/files/${r.body.data.id}`)).headers['content-type']).toMatch(/image/);
    expect((await up(Buffer.from('<svg onload=alert(1)>'), 'a.png')).status).toBe(400);
  });
});
