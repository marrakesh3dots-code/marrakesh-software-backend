import { z } from 'zod';
import { APPT_SOURCES, APPT_STATUSES, INVOICE_STATUSES, LINE_STATUSES, LOYALTY_TYPES, PAYMENT_METHODS, VISIT_STATUSES } from '../constants/enums';
import { amount, dates, dateStr, id, idemKey, nullableDate, nullableId, opt, optDate, optId, optText, page, reqText, timeStr } from './common';

const line = z.object({ service: id, variant: nullableId, staff: nullableId, start: opt(timeStr) });
export const apptList = z.object({ ...page, ...dates, limit: z.coerce.number().int().min(1).max(1000).default(50), customer: optId, staff: optId, service: optId, status: opt(z.enum(APPT_STATUSES)), lead: optId });
export const apptCreate = z.object({
  customer: id, lead: optId, date: dateStr, time: timeStr, services: z.array(line).min(1, 'Add at least one service').max(15), notes: optText(1000),
  source: z.enum(APPT_SOURCES).default('Receptionist'), status: z.enum(['Requested', 'Pending Confirmation', 'Confirmed']).default('Confirmed'),
});
export const apptUpdate = z.object({ date: dateStr, time: timeStr, services: z.array(line).min(1, 'Add at least one service').max(15), notes: optText(1000) });
export const apptReschedule = z.object({ date: dateStr, time: timeStr, reason: optText(300) });
export const apptStatus = z.object({ status: z.enum(APPT_STATUSES), reason: optText(300) });
export const availability = z.object({ date: dateStr, duration: z.coerce.number().int().min(5).max(960).default(30), services: z.string().max(600).optional(), exclude: optId });

const visitLine = z.object({ _id: optId, service: id, variant: nullableId, staff: nullableId, qty: z.number().int().min(1).max(50).default(1) });
export const visitList = z.object({ ...page, ...dates, customer: optId, staff: optId, status: opt(z.enum(VISIT_STATUSES)), unbilled: z.preprocess((v) => v === 'true' || v === true, z.boolean()) });
export const visitCreate = z.object({ customer: id, services: z.array(visitLine).min(1, 'Add at least one service').max(20), notes: optText(1000) });
export const visitUpdate = z.object({
  services: z.array(visitLine).min(1, 'Add at least one service').max(20).optional(), notes: optText(1000), nextVisitDate: nullableDate,
  feedback: z.object({ rating: z.number().int().min(1).max(5), comment: optText(500) }).optional(),
});
export const lineStatus = z.object({ status: z.enum(LINE_STATUSES) });
export const reason = z.object({ reason: reqText('Reason', 300) });

const discount = { discountType: z.enum(['amount', 'percent']).default('amount'), discountValue: z.number().min(0).default(0) };
const item = z.object({ service: id, variant: nullableId, staff: nullableId, qty: z.number().int().min(1).max(50).default(1), price: amount.nullable().optional(), overrideReason: optText(200), ...discount });
const split = z.object({ method: z.enum(PAYMENT_METHODS), amount: amount.min(1, 'Enter an amount'), reference: optText(80) });
export const quote = z.object({ customer: optId, visit: optId, items: z.array(item).min(1, 'Add at least one service').max(40), ...discount, discountReason: optText(200), redeemPoints: z.number().int().min(0).default(0), notes: optText(500) });
export const invoiceCreate = quote.extend({
  customer: id, payments: z.array(split).max(5).default([]), idempotencyKey: idemKey, draft: optId, completeVisit: z.boolean().default(true), newVisit: z.boolean().default(false), nextVisitDate: optDate,
});
export const draft = quote.extend({ customer: id, draft: optId });
export const invoiceList = z.object({ ...page, ...dates, customer: optId, status: opt(z.enum(INVOICE_STATUSES)), outstanding: z.preprocess((v) => v === 'true' || v === true, z.boolean()) });
export const paymentCreate = z.object({ invoice: id, payments: z.array(split).min(1).max(5), idempotencyKey: idemKey });
export const paymentList = z.object({ ...page, ...dates, customer: optId, invoice: optId, method: opt(z.enum(PAYMENT_METHODS)), type: opt(z.enum(['payments', 'refunds'])) });
export const refund = z.object({ amount: amount.min(1, 'Enter an amount'), method: z.enum(PAYMENT_METHODS), reference: optText(80), reason: reqText('Reason', 300), idempotencyKey: idemKey });
export const loyaltyList = z.object({ ...page, ...dates, customer: optId, type: opt(z.enum(LOYALTY_TYPES)) });
export const loyaltyAdjust = z.object({ customer: id, points: z.number().int().min(-100_000).max(100_000).refine((n) => n !== 0, 'Enter points'), reason: reqText('Reason', 300), idempotencyKey: idemKey });
export const balances = z.object({ ...page });
export const emailInvoice = z.object({ email: z.email('Enter a valid email') });
