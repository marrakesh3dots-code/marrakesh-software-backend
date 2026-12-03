import { z } from 'zod';
import { normalizePhone } from '../utils/phone';

export const id = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid reference');
export const optId = z.preprocess((v) => (v === '' || v === null ? undefined : v), id.optional());
/** Accepts an id, or null / '' to clear the field. */
export const nullableId = z.preprocess((v) => (v === '' ? null : v), id.nullable().optional());
export const text = (max = 500) => z.string().trim().max(max, `Use at most ${max} characters`);
export const reqText = (label: string, max = 120) => text(max).min(1, `${label} is required`);
export const optText = (max = 500) => z.preprocess((v) => (v === null ? '' : v), text(max).optional());
export const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a valid date').refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s), 'Use a valid date');
export const optDate = z.preprocess((v) => (v === '' || v === null ? undefined : v), dateStr.optional());
/** A date, or null / '' to clear the field. */
export const nullableDate = z.preprocess((v) => (v === '' ? null : v), dateStr.nullable().optional());
export const timeStr = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a valid time');
export const optEmail = z.preprocess((v) => (v === '' || v === null ? undefined : v), z.email('Enter a valid email').toLowerCase().optional());
export const phone = z.string().transform((v, ctx) => {
  const p = normalizePhone(v);
  if (!p) { ctx.addIssue({ code: 'custom', message: 'Enter a valid mobile number' }); return z.NEVER; }
  return p;
});
export const optPhone = z.preprocess((v) => (v === '' || v === null ? undefined : v), phone.optional());
export const amount = z.number().int('Amount must be whole paise').min(0).max(100_000_000_00);
export const nullableAmount = amount.nullable().optional();
export const bool = z.preprocess((v) => (v === 'true' ? true : v === 'false' ? false : v), z.boolean().optional());
export const idemKey = z.string().min(8).max(80);
export const page = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(20),
  sort: z.string().max(40).optional(),
  order: z.enum(['asc', 'desc']).optional(),
  q: z.string().trim().max(100).optional(),
};
export const dates = { from: optDate, to: optDate };
export const idParam = z.object({ id });
export const opt = <T extends z.ZodType>(s: T) => z.preprocess((v) => (v === '' ? undefined : v), s.optional());
