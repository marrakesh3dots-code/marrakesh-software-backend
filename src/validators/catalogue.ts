import { z } from 'zod';
import { bool, dateStr, id, nullableAmount, nullableDate, nullableId, optDate, optEmail, optId, optPhone, optText, page, reqText, timeStr } from './common';

export const category = z.object({ name: reqText('Name', 80), description: optText(500), image: optText(60), order: z.number().int().min(0).max(9999).default(0), active: z.boolean().default(true) });
export const subcategory = z.object({ category: id, name: reqText('Name', 80), description: optText(500), order: z.number().int().min(0).max(9999).default(0), active: z.boolean().default(true) });
export const service = z.object({
  name: reqText('Name', 100), category: id, subcategory: nullableId, description: optText(1000), image: optText(60),
  price: nullableAmount, promoPrice: nullableAmount, promoFrom: nullableDate, promoTo: nullableDate, duration: z.number().int().min(5).max(960),
  variants: z.array(z.object({ _id: optId, name: reqText('Variation', 60), price: nullableAmount, duration: z.number().int().min(5).max(960).nullable().optional() })).max(20).default([]),
  loyaltyPoints: z.number().int().min(0).max(100_000).default(0), tax: nullableId, order: z.number().int().min(0).max(9999).default(0), active: z.boolean().default(true),
  staff: z.array(id).max(200).optional(),
}).refine((s) => s.promoPrice == null || s.price == null || s.promoPrice < s.price, { message: 'Promotional price must be below the regular price', path: ['promoPrice'] });
export const serviceList = z.object({ ...page, category: optId, subcategory: optId, active: bool, all: bool });

const hours = z.array(z.object({ day: z.number().int().min(0).max(6), start: timeStr, end: timeStr, off: z.boolean().default(false) }).refine((h) => h.off || h.end > h.start, 'End time must be after start time')).length(7);
export const staff = z.object({
  name: reqText('Name', 80), phone: optPhone, email: optEmail, designation: optText(80), joiningDate: optDate, image: optText(60), skills: z.array(reqText('Skill', 40)).max(30).default([]),
  allServices: z.boolean().default(false), services: z.array(id).max(1000).default([]), workingHours: hours,
  leaves: z.array(z.object({ from: dateStr, to: dateStr, reason: optText(120) }).refine((l) => l.to >= l.from, 'Leave must end on or after it starts')).max(200).default([]),
  status: z.enum(['Active', 'On Leave', 'Inactive']).default('Active'), user: nullableId, color: optText(9),
});
export const staffList = z.object({ ...page, status: z.preprocess((v) => v || undefined, z.enum(['Active', 'On Leave', 'Inactive']).optional()), service: optId });
