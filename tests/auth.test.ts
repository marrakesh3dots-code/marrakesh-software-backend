import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditLog, Role, User } from '../src/models';
import { bootstrap } from '../src/services/bootstrap';
import { app, as, login, PW, start, stop } from './helpers';

beforeAll(start);
afterAll(stop);

describe('bootstrap and first login', () => {
  it('creates a hashed admin who must change the password, and never resets it', async () => {
    const u = await User.findOne({ email: 'admin@test.local' }).select('+passwordHash');
    expect(u.mustChangePassword).toBe(true);
    expect(u.passwordHash).toMatch(/^\$2/);
    let c = await login('admin@test.local', 'first-login-1');
    expect(c.res.body.data.mustChangePassword).toBe(true);
    expect((await c.get('/customers')).body.code).toBe('PASSWORD_CHANGE_REQUIRED');
    expect((await c.post('/auth/change-password', { currentPassword: 'first-login-1', newPassword: '123456' })).status).toBe(422);
    expect((await c.post('/auth/change-password', { currentPassword: 'nope', newPassword: PW })).status).toBe(422);
    expect((await c.post('/auth/change-password', { currentPassword: 'first-login-1', newPassword: PW })).status).toBe(200);
    expect((await c.get('/customers')).status).toBe(200);
    await bootstrap(); await bootstrap();
    expect((await login('admin@test.local', 'first-login-1')).res.status).toBe(401);
    c = await login('admin@test.local', PW);
    expect(c.res.status).toBe(200);
    expect(await User.countDocuments({ email: 'admin@test.local' })).toBe(1);
  });
});

describe('sessions', () => {
  it('rejects bad credentials, missing sessions and forged cookies alike', async () => {
    const a = await login('nobody@test.local', 'x'); const b = await login('admin@test.local', 'x');
    expect(a.res.status).toBe(401);
    expect(a.res.body.message).toBe(b.res.body.message);
    expect((await request(app).get('/api/v1/customers')).status).toBe(401);
    expect((await request(app).get('/api/v1/customers').set('Cookie', 'mkerp_session=abc')).status).toBe(401);
  });
  it('sets an httpOnly cookie and revokes on logout', async () => {
    const c = await as('Manager');
    expect(c.res.headers['set-cookie'][0]).toMatch(/HttpOnly/);
    expect(JSON.stringify(c.res.body)).not.toMatch(/passwordHash|token/i);
    await c.post('/auth/logout');
    expect((await c.get('/auth/me')).status).toBe(401);
  });
  it('blocks writes without the CSRF header or from unknown origins', async () => {
    const c = await as('Manager');
    expect((await request(app).post('/api/v1/customers').set('Cookie', c.cookie).send({})).body.code).toBe('CSRF');
    expect((await c.post('/customers', {}).set('Origin', 'https://evil.example')).body.code).toBe('ORIGIN');
  });
  it('locks after repeated failures', async () => {
    const c = await as('Manager');
    for (let i = 0; i < 8; i++) await login(c.user.email, 'wrong');
    expect((await login(c.user.email, PW)).res.body.code).toBe('LOCKED');
  });
  it('deactivation ends sessions at once', async () => {
    const admin = await as('Super Admin'); const c = await as('Receptionist');
    expect((await admin.patch(`/users/${c.user._id}`, { active: false })).status).toBe(200);
    expect((await c.get('/auth/me')).status).toBe(401);
    expect((await login(c.user.email, PW)).res.status).toBe(401);
  });
  it('rejects operator objects in place of strings', async () => {
    const r = await request(app).post('/api/v1/auth/login').set('X-Requested-With', 'marrakesh-erp').send({ email: { $ne: null }, password: { $ne: null } });
    expect(r.status).toBe(422);
  });
});

describe('users and roles', () => {
  it('creates users who must change password, and audits without secrets', async () => {
    const admin = await as('Super Admin');
    const role = await Role.findOne({ name: 'Receptionist' });
    const r = await admin.post('/users', { name: 'Rec', email: 'Rec@Test.Local', role: String(role._id), password: 'Temporary-99' });
    expect(r.status).toBe(201);
    expect((await login('rec@test.local', 'Temporary-99')).res.body.data.mustChangePassword).toBe(true);
    const list = await admin.get('/users');
    expect(JSON.stringify(list.body)).not.toMatch(/passwordHash/);
    const log = await AuditLog.findOne({ action: 'user.created' }).lean();
    expect(JSON.stringify(log)).not.toContain('Temporary-99');
    expect((await admin.post(`/users/${r.body.data._id}/reset-password`, { password: 'Another-pass-88' })).status).toBe(200);
    expect((await login('rec@test.local', 'Another-pass-88')).res.status).toBe(200);
  });
  it('stops privilege escalation', async () => {
    const admin = await as('Super Admin');
    const made = await admin.post('/roles', { name: 'HR', permissions: ['users.manage', 'roles.manage'] });
    expect(made.status).toBe(201);
    const hr = await as('HR');
    const sup = await Role.findOne({ name: 'Super Admin' });
    expect((await hr.post('/users', { name: 'X', email: 'x@test.local', role: String(sup._id), password: 'Temporary-99' })).status).toBe(403);
    expect((await hr.post('/roles', { name: 'Sneaky', permissions: ['payments.refund'] })).status).toBe(403);
    expect((await hr.put(`/roles/${sup._id}`, { name: 'Super Admin', permissions: [] })).status).toBe(403);
    expect((await hr.post(`/users/${admin.user._id}/reset-password`, { password: 'Hijacked-pass-1' })).status).toBe(403);
    expect((await admin.post('/roles', { name: 'Wild', permissions: ['*'] })).status).toBe(422);
  });
  it('protects own account and built-in roles', async () => {
    const admin = await as('Super Admin');
    expect((await admin.patch(`/users/${admin.user._id}`, { active: false })).status).toBe(400);
    const rec = await Role.findOne({ name: 'Receptionist' });
    expect((await admin.del(`/roles/${rec._id}`)).status).toBe(400);
  });
  it.each([
    ['Salon Staff', ['/customers', '/invoices', '/payments', '/users', '/reports', '/settings', '/audit-logs', '/leads', '/dashboard']],
    ['Marketing Staff', ['/invoices', '/payments', '/users', '/settings', '/audit-logs', '/reports/sales-daily']],
    ['Billing Staff', ['/leads', '/users', '/settings', '/audit-logs', '/reports']],
    ['Receptionist', ['/users', '/settings', '/audit-logs', '/reports', '/customers/export']],
    ['Manager', ['/users', '/settings', '/roles']],
  ])('%s is refused by the server', async (role, urls) => {
    const c = await as(role);
    for (const u of urls) expect((await c.get(u)).status, u).toBe(403);
  });
  it('resets by single-use token', async () => {
    const c = await as('Manager');
    const { createHash } = await import('node:crypto');
    const token = 'a'.repeat(64);
    await User.updateOne({ _id: c.user._id }, { resetTokenHash: createHash('sha256').update(token).digest('hex'), resetTokenExpires: new Date(Date.now() + 60000) });
    expect((await c.post('/auth/reset-password', { token, newPassword: 'Brand-new-55x' })).status).toBe(200);
    expect((await c.post('/auth/reset-password', { token, newPassword: 'Brand-new-66x' })).status).toBe(400);
    expect((await login(c.user.email, 'Brand-new-55x')).res.status).toBe(200);
    expect((await c.post('/auth/forgot-password', { email: 'ghost@test.local' })).status).toBe(200);
  });
});
