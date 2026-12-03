import { LEAD_SOURCES, OPEN_LEAD_STATUSES } from '../constants/enums';
import { Lead, LeadActivity, Service } from '../models';
import type { Actor } from '../types';
import { AppError, badRequest, fieldError, notFound } from '../utils/errors';
import { escapeRegex } from '../utils/http';
import { DAY, showDate } from '../utils/dates';
import { audit, diff } from './audit';
import { createCustomer, findByPhone } from './customers';
import { notifyPermission, notifyUsers } from './notifications';
import { nextCode } from './sequence';

export const logActivity = (lead: unknown, type: string, text: string, actor: Actor | null, meta?: any) =>
  LeadActivity.create({ lead, type, text, meta, user: actor?.id, username: actor?.name ?? 'System' });

export async function createLead(data: any, actor: Actor | null) {
  if (data.service && !data.interestedService) data.interestedService = (await Service.findById(data.service).lean())?.name;
  const customer = await findByPhone(data.phone).lean();
  const lead = await Lead.create({ ...data, code: await nextCode('lead', 'LEAD'), customer: customer?._id, createdBy: actor?.id });
  await logActivity(lead._id, 'created', `Enquiry received from ${lead.source}`, actor, { message: data.message });
  if (customer) await logActivity(lead._id, 'linked', `Matched existing customer ${customer.code} ${customer.name}`, null);
  await audit(actor, { action: 'lead.created', module: 'Leads', recordId: lead._id, recordLabel: `${lead.code} ${lead.name}`, new: data });
  if (lead.assignedTo) await notifyUsers([lead.assignedTo], { type: 'lead', title: 'A lead was assigned to you', body: lead.name, link: `/leads?id=${lead._id}` });
  return lead;
}

export async function updateLead(id: string, data: any, actor: Actor) {
  const before = await Lead.findById(id).lean();
  if (!before) throw notFound('Lead');
  const set: any = { ...data };
  if (data.status && data.status !== before.status) {
    // Revenue conversion comes only from a paid invoice (see markConverted).
    if (data.status === 'Converted') throw fieldError('status', 'A lead becomes Converted automatically when its first bill is paid');
    if (before.status === 'Converted') throw badRequest('A converted lead keeps its status');
    if (data.status === 'Lost' && !data.lostReason) throw fieldError('lostReason', 'Enter why this lead was lost');
  }
  if (data.phone && data.phone !== before.phone) set.customer = (await findByPhone(data.phone).lean())?._id ?? null;
  const after = await Lead.findByIdAndUpdate(id, set, { returnDocument: 'after', runValidators: true }).lean();
  if (after.status !== before.status) await logActivity(id, 'status', `${before.status} to ${after.status}${data.lostReason ? `: ${data.lostReason}` : ''}`, actor);
  if (data.followUpDate && data.followUpDate !== before.followUpDate) await logActivity(id, 'follow-up', `Follow-up set for ${showDate(data.followUpDate)}`, actor);
  if (data.assignedTo && String(data.assignedTo) !== String(before.assignedTo)) {
    await logActivity(id, 'assigned', 'Lead assigned', actor, { to: data.assignedTo });
    await notifyUsers([data.assignedTo], { type: 'lead', title: 'A lead was assigned to you', body: after.name, link: `/leads?id=${id}` });
  }
  if (data.archived !== undefined && data.archived !== before.archived) await logActivity(id, 'archive', data.archived ? 'Archived' : 'Restored', actor);
  await audit(actor, { action: after.status !== before.status ? 'lead.status_changed' : 'lead.updated', module: 'Leads', recordId: id, recordLabel: `${after.code} ${after.name}`, ...diff(before, after) });
  return after;
}

export async function contactLead(id: string, data: any, actor: Actor) {
  const lead = await Lead.findById(id).lean();
  if (!lead) throw notFound('Lead');
  await Lead.updateOne({ _id: id }, { $inc: { contactAttempts: 1 }, $set: { lastContactedAt: new Date() } });
  await logActivity(id, 'contact', [`${data.channel}: ${data.outcome}`, data.note].filter(Boolean).join('. '), actor);
  const set: any = {};
  if (data.status) set.status = data.status;
  else if (lead.status === 'New') set.status = 'Contacted';
  if (data.lostReason) set.lostReason = data.lostReason;
  if (data.followUpDate !== undefined) set.followUpDate = data.followUpDate;
  return Object.keys(set).length ? updateLead(id, set, actor) : Lead.findById(id).lean();
}

/** Links the lead to the customer with the same mobile, creating one only when none exists. Safe to repeat. */
export async function convertLead(id: string, actor: Actor) {
  const lead = await Lead.findById(id);
  if (!lead) throw notFound('Lead');
  let customer = await findByPhone(lead.phone);
  let isNew = false;
  if (!customer) {
    try {
      customer = await createCustomer({ name: lead.name, phone: lead.phone, whatsapp: lead.whatsapp, email: lead.email }, actor);
      isNew = true;
    } catch (e: any) {
      // Someone registered the same number a moment earlier: use that record.
      if (e?.code !== 11000 && !(e instanceof AppError && e.code === 'CUSTOMER_EXISTS')) throw e;
      customer = await findByPhone(lead.phone);
    }
  }
  const linked = String(lead.customer ?? '') !== String(customer._id) || isNew;
  lead.customer = customer._id;
  if (lead.status === 'New' || lead.status === 'Contacted') lead.status = 'Interested';
  await lead.save();
  if (linked) {
    await logActivity(id, 'linked', `${isNew ? 'Created' : 'Linked to existing'} customer ${customer.code}`, actor);
    await audit(actor, { action: 'lead.linked_to_customer', module: 'Leads', recordId: id, recordLabel: lead.code, new: { customer: customer.code, isNew } });
  }
  return { lead, customer, isNew };
}

/** Marks the lead behind a fully paid invoice as converted. Called once per invoice after payment. */
export async function markConverted(invoice: any, appointmentLead?: unknown) {
  const open = { status: { $in: OPEN_LEAD_STATUSES }, createdAt: { $lte: invoice.date } };
  const lead = (appointmentLead && (await Lead.findOne({ _id: appointmentLead, status: { $ne: 'Converted' } }))) || (await Lead.findOne({ customer: invoice.customer, ...open }).sort({ createdAt: -1 }));
  if (!lead) return;
  const r = await Lead.updateOne({ _id: lead._id, status: { $ne: 'Converted' } }, { status: 'Converted', customer: invoice.customer, convertedAt: new Date(), convertedInvoice: invoice._id, convertedAmount: invoice.total, followUpDate: null });
  if (!r.modifiedCount) return;
  await logActivity(lead._id, 'converted', `Converted by paid invoice ${invoice.number}`, null);
  await audit(null, { action: 'lead.status_changed', module: 'Leads', recordId: lead._id, recordLabel: lead.code, old: { status: lead.status }, new: { status: 'Converted', invoice: invoice.number } });
}

const DEDUPE_DAYS = 7;
/** Website enquiry: validates, matches customers, and adds to a recent open lead rather than creating a second one. */
export async function receiveEnquiry(data: any) {
  const { company, preferredDate, preferredTime, page, marketingConsent, source, service, ...d } = data;
  const links = (d.message ?? '').match(/https?:\/\/|www\./gi)?.length ?? 0;
  if (company || links > 2) return { status: 'received' as const, spam: true }; // same reply, so bots learn nothing
  const hour = await LeadActivity.countDocuments({ type: 'enquiry', 'meta.phone': d.phone, createdAt: { $gt: new Date(Date.now() - 3_600_000) } });
  if (hour >= 6) throw new AppError(429, 'Too many enquiries from this number. Please call the salon.', 'RATE_LIMITED');
  const match = service ? await Service.findOne({ name: { $regex: `^${escapeRegex(service)}( facial| treatment)?$`, $options: 'i' }, active: true }).lean() : null;
  const text = [d.message, preferredDate && `Preferred date: ${showDate(preferredDate)}`, preferredTime && `Preferred time: ${preferredTime}`].filter(Boolean).join('\n');
  const src = LEAD_SOURCES.find((s) => s.toLowerCase() === (source ?? 'website').toLowerCase()) ?? 'Website';
  const meta = { phone: d.phone, service, message: text, page, marketingConsent };
  const open = await Lead.findOne({ phone: d.phone, archived: false, status: { $in: OPEN_LEAD_STATUSES }, createdAt: { $gt: new Date(Date.now() - DEDUPE_DAYS * DAY) } }).sort({ createdAt: -1 });
  if (open) {
    const last = await LeadActivity.findOne({ lead: open._id, type: 'enquiry' }).sort({ createdAt: -1 }).lean();
    const repeat = last && Date.now() - +last.createdAt < 10 * 60_000 && last.meta?.message === text && last.meta?.service === service;
    if (!repeat) {
      await logActivity(open._id, 'enquiry', [service, text].filter(Boolean).join(': ') || 'Enquired again', null, meta);
      await notifyPermission('leads.view', { type: 'enquiry', title: 'New website enquiry', body: `${open.name} enquired again`, link: `/leads?id=${open._id}` });
    }
    return { status: 'received' as const, reference: open.code, duplicate: true };
  }
  const lead = await createLead({ ...d, message: text, source: src, interestedService: match?.name ?? service, service: match?._id }, null);
  await logActivity(lead._id, 'enquiry', [service, text].filter(Boolean).join(': ') || 'Website enquiry', null, meta);
  await notifyPermission('leads.view', { type: 'enquiry', title: 'New website enquiry', body: `${lead.name}${service ? ` about ${service}` : ''}`, link: `/leads?id=${lead._id}` });
  return { status: 'received' as const, reference: lead.code, duplicate: false, existingCustomer: !!lead.customer };
}
