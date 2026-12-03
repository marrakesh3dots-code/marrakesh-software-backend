import mongoose from 'mongoose';
import crypto from 'node:crypto';
import request from 'supertest';
import { createApp } from '../src/app';
import { connectDb } from '../src/config/db';
import { Category, Role, Service, Staff, User } from '../src/models';
import { bootstrap } from '../src/services/bootstrap';
import { hashPassword } from '../src/services/auth';
import { addDays, istDate } from '../src/utils/dates';

export const app = createApp();
export const PW = 'Strong-pass-77';
export const key = () => crypto.randomUUID();
export const tomorrow = () => addDays(istDate(), 1);

export async function start() {
  const u = new URL(process.env.TEST_MONGO!);
  u.pathname = `/t_${crypto.randomBytes(5).toString('hex')}`;
  await connectDb(u.toString());
  await bootstrap();
}
export async function stop() { await mongoose.connection.dropDatabase(); await mongoose.disconnect(); }

/** Signed-in client for a role. */
export async function as(roleName: string, email = `${roleName.toLowerCase().replace(/\W/g, '')}-${crypto.randomBytes(3).toString('hex')}@test.local`) {
  const role = await Role.findOne({ name: roleName });
  const user = await User.create({ name: `${roleName} User`, email, passwordHash: await hashPassword(PW), role: role._id });
  return { ...(await login(email, PW)), user };
}
export async function login(email: string, password: string) {
  const r = await request(app).post('/api/v1/auth/login').set('X-Requested-With', 'marrakesh-erp').send({ email, password });
  const cookie = r.headers['set-cookie']?.[0]?.split(';')[0] ?? '';
  const call = (m: 'get' | 'post' | 'put' | 'patch' | 'delete') => (url: string, body?: any) => {
    const q = request(app)[m](`/api/v1${url}`).set('Cookie', cookie).set('X-Requested-With', 'marrakesh-erp');
    return body ? q.send(body) : q;
  };
  return { res: r, cookie, get: call('get'), post: call('post'), put: call('put'), patch: call('patch'), del: call('delete') };
}
export type Client = Awaited<ReturnType<typeof login>>;

let n = 0;
export const week = (start = '09:00', end = '21:00') => Array.from({ length: 7 }, (_, day) => ({ day, start, end, off: false }));
export async function fixtures() {
  const category = await Category.create({ name: `Cat ${++n}-${Date.now()}` });
  const [cut, facial] = await Service.create([{ name: 'Test Cut', category: category._id, price: 50000, duration: 30, loyaltyPoints: 10 }, { name: 'Test Facial', category: category._id, price: 120000, duration: 60, loyaltyPoints: 20 }], { ordered: true });
  const mk = (name: string, extra = {}) => Staff.create({ code: `T-${++n}-${Date.now()}`, name, allServices: true, workingHours: week(), ...extra });
  return { category, cut, facial, anu: await mk('Anu'), bina: await mk('Bina'), mk };
}
let phone = 9000000000;
export const newPhone = () => String(++phone + Math.floor(Math.random() * 1000) * 100_000);
export async function customer(c: Client, data: any = {}) {
  const r = await c.post('/customers', { name: 'Test Customer', phone: newPhone(), ...data });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  return r.body.data;
}
export const bill = (cust: any, items: any[], extra: any = {}) => ({ customer: cust._id, items, idempotencyKey: key(), ...extra });
