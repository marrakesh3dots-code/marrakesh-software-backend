import { z } from 'zod';
import { PERMISSION_KEYS } from '../constants/permissions';
import { bool, dateStr, dates, id, optId, optPhone, optText, page, reqText } from './common';

const email = z.email('Enter a valid email').trim().toLowerCase();
const password = z.string().min(1, 'Password is required').max(200);

export const login = z.object({ email, password });
export const changePassword = z.object({ currentPassword: password, newPassword: password });
export const forgot = z.object({ email });
export const reset = z.object({ token: z.string().regex(/^[a-f\d]{64}$/, 'Invalid link'), newPassword: password });
export const profile = z.object({ name: reqText('Name', 80) });

export const userList = z.object({ ...page, active: bool });
export const userCreate = z.object({ name: reqText('Name', 80), email, phone: optPhone, role: id, password });
export const userUpdate = z.object({ name: reqText('Name', 80).optional(), email: email.optional(), phone: optPhone, role: id.optional(), active: z.boolean().optional() });
export const userPassword = z.object({ password });
export const role = z.object({ name: reqText('Role name', 60), description: optText(200), permissions: z.array(z.string().refine((p) => PERMISSION_KEYS.includes(p), 'Unknown permission')).max(100) });

export const tax = z.object({
  name: reqText('Tax name', 60), sac: optText(12), inclusive: z.boolean().default(false), active: z.boolean().default(true),
  rates: z.array(z.object({ rate: z.number().min(0).max(100).refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, 'Use at most 2 decimals'), effectiveFrom: dateStr })).min(1, 'Add a rate').max(30),
});
export const applyTax = z.object({ services: z.array(id).max(1000) });
export const auditList = z.object({ ...page, ...dates, module: z.string().max(40).optional(), user: optId, recordId: z.string().max(40).optional() });
export const read = z.object({ id: optId });
export const subscribe = z.object({ endpoint: z.url().max(1000).refine((u) => u.startsWith('https://'), 'Invalid endpoint'), keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }) });
export const unsubscribe = z.object({ endpoint: z.string().max(1000) });
