import { z } from 'zod';
import { CONSENT, LEAD_SOURCES, LEAD_STATUSES, MESSAGE_STATUSES, TEMPLATE_CATEGORIES } from '../constants/enums';
import { bool, dates, dateStr, id, nullableDate, nullableId, opt, optDate, optEmail, optId, optPhone, optText, page, phone, reqText, text } from './common';

const nullablePhone = z.preprocess((v) => (v === '' ? null : v), z.union([z.null(), phone]).optional());
const nullableEmail = z.preprocess((v) => (v === '' ? null : v), z.email('Enter a valid email').toLowerCase().nullable().optional());

export const leadList = z.object({
  ...page, ...dates, status: opt(z.enum(LEAD_STATUSES)), source: opt(z.enum(LEAD_SOURCES)), assignedTo: optId, archived: bool, open: bool, due: bool, customer: optId,
});
export const leadCreate = z.object({
  name: reqText('Name'), phone, whatsapp: optPhone, email: optEmail, service: optId, interestedService: optText(120), message: optText(2000),
  source: z.enum(LEAD_SOURCES).default('Walk-in'), campaign: optText(120), assignedTo: optId, followUpDate: optDate, notes: optText(2000),
});
export const leadUpdate = z.object({
  name: reqText('Name').optional(), phone: phone.optional(), whatsapp: nullablePhone, email: nullableEmail, service: nullableId, interestedService: optText(120), message: optText(2000),
  source: z.enum(LEAD_SOURCES).optional(), campaign: optText(120), assignedTo: nullableId, followUpDate: nullableDate, notes: optText(2000),
  status: z.enum(LEAD_STATUSES).optional(), lostReason: optText(300), archived: z.boolean().optional(),
});
export const leadContact = z.object({
  channel: z.enum(['Phone', 'WhatsApp', 'In person', 'Email', 'Other']), outcome: z.enum(['Spoke', 'No answer', 'Message left', 'Wrong number']),
  note: optText(1000), followUpDate: nullableDate, status: z.enum(LEAD_STATUSES).optional(), lostReason: optText(300),
});
export const leadNote = z.object({ text: reqText('Note', 2000) });
export const enquiry = z.object({
  name: reqText('Name'), phone, email: optEmail, service: optText(120), message: optText(2000), source: optText(30), campaign: optText(120),
  preferredDate: optDate, preferredTime: optText(40), page: optText(300), marketingConsent: z.boolean().optional(),
  company: optText(200), // honeypot: hidden on the website, so only bots fill it in
});

const customer = {
  whatsapp: nullablePhone, email: nullableEmail, birthday: nullableDate, gender: z.enum(['', 'Female', 'Male', 'Other']).optional(), address: optText(400),
  tags: z.array(reqText('Tag', 30)).max(15).optional(), notes: optText(2000), marketingConsent: z.enum(CONSENT).optional(),
};
export const customerCreate = z.object({ name: reqText('Name'), phone, ...customer });
export const customerUpdate = z.object({ name: reqText('Name').optional(), phone: phone.optional(), ...customer, status: z.enum(['Active', 'Archived']).optional(), nextVisitDate: nullableDate });
export const customerList = z.object({
  ...page, tag: opt(text(30)), status: opt(z.enum(['Active', 'Archived', 'Merged'])), consent: opt(z.enum(CONSENT)), inactiveDays: opt(z.coerce.number().int().min(1).max(3650)),
  hasPoints: bool, gender: opt(z.enum(['Female', 'Male', 'Other'])), registeredFrom: optDate, registeredTo: optDate,
});
export const customerSearch = z.object({ q: z.string().trim().max(80).default('') });
export const merge = z.object({ source: id, target: id, reason: reqText('Reason', 300) }).refine((m) => m.source !== m.target, { message: 'Choose two different customers', path: ['source'] });
export const note = z.object({ text: reqText('Note', 2000) });

export const template = z.object({ name: reqText('Name', 80), body: reqText('Message', 2000), category: z.enum(TEMPLATE_CATEGORIES), active: z.boolean().default(true) });
export const segment = z.object({ ...page, segment: z.enum(['recent', 'due', 'inactive1', 'inactive2', 'inactive3', 'vip', 'missed', 'birthday', 'points', 'no_future']) });
export const prepare = z.object({ customer: id, template: optId, body: opt(text(2000).min(1)), appointment: optId, segment: optText(30), save: z.boolean().default(false) });
export const messageStatus = z.object({ status: z.enum(MESSAGE_STATUSES), note: optText(300) });
export const messageList = z.object({ ...page, ...dates, customer: optId, status: opt(z.enum(MESSAGE_STATUSES)) });

export const taskList = z.object({ ...page, status: opt(z.enum(['Open', 'Done', 'Cancelled'])), due: bool, customer: optId, assignedTo: optId });
export const taskCreate = z.object({ title: reqText('Title', 160), notes: optText(1000), customer: optId, lead: optId, dueDate: dateStr, assignedTo: optId });
export const taskUpdate = z.object({ title: reqText('Title', 160).optional(), notes: optText(1000), dueDate: dateStr.optional(), assignedTo: nullableId, status: z.enum(['Open', 'Done', 'Cancelled']).optional(), outcome: optText(500) });
