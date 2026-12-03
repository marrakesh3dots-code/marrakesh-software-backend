import { Schema } from 'mongoose';
import { CONSENT, LEAD_SOURCES, LEAD_STATUSES, MESSAGE_STATUSES, TEMPLATE_CATEGORIES } from '../constants/enums';
import { define, paise, ref } from './base';

const lead = new Schema({
  code: { type: String, unique: true, required: true },
  name: { type: String, required: true, trim: true },
  phone: { type: String, required: true }, whatsapp: String, email: String,
  service: ref('Service'), interestedService: String, message: String,
  source: { type: String, enum: LEAD_SOURCES, default: 'Other' }, campaign: String,
  assignedTo: ref('User'), status: { type: String, enum: LEAD_STATUSES, default: 'New' },
  customer: ref('Customer'), lastContactedAt: Date, contactAttempts: { type: Number, default: 0 },
  followUpDate: String, lostReason: String, notes: String,
  convertedAt: Date, convertedInvoice: ref('Invoice'), convertedAmount: paise(),
  archived: { type: Boolean, default: false }, createdBy: ref('User'),
}, { timestamps: true });
lead.index({ status: 1, followUpDate: 1 });
lead.index({ phone: 1 });
lead.index({ createdAt: -1 });
lead.index({ customer: 1 });
lead.index({ assignedTo: 1 });
export const Lead = define('Lead', lead, 'leads');

const activity = new Schema({
  lead: ref('Lead', true), type: { type: String, required: true }, text: String, meta: Schema.Types.Mixed, user: ref('User'), username: String,
}, { timestamps: { createdAt: true, updatedAt: false } });
activity.index({ lead: 1, createdAt: -1 });
export const LeadActivity = define('LeadActivity', activity, 'leadActivities');

const customer = new Schema({
  code: { type: String, unique: true, required: true },
  name: { type: String, required: true, trim: true },
  phone: { type: String, required: true }, whatsapp: String, email: String,
  birthday: String, birthdayMD: String, gender: { type: String, enum: ['', 'Female', 'Male', 'Other'], default: '' }, address: String,
  registeredAt: { type: Date, default: Date.now }, tags: { type: [String], default: ['New'] },
  notes: String, marketingConsent: { type: String, enum: CONSENT, default: 'Unknown' }, consentUpdatedAt: Date,
  status: { type: String, enum: ['Active', 'Archived', 'Merged'], default: 'Active' }, mergedInto: ref('Customer'),
  // Cached from the loyalty ledger; only services/loyalty.ts writes it, in the same transaction as the ledger row.
  loyaltyBalance: { type: Number, default: 0 },
  lastVisitAt: Date, nextVisitDate: String, visitCount: { type: Number, default: 0 },
  createdBy: ref('User'),
}, { timestamps: true });
customer.index({ phone: 1 }, { unique: true, partialFilterExpression: { status: { $in: ['Active', 'Archived'] } } });
customer.index({ name: 1 });
customer.index({ lastVisitAt: 1 });
customer.index({ tags: 1 });
customer.index({ birthdayMD: 1 });
customer.index({ nextVisitDate: 1 });
export const Customer = define('Customer', customer, 'customers');

const note = new Schema({ customer: ref('Customer', true), text: { type: String, required: true }, user: ref('User'), username: String }, { timestamps: true });
note.index({ customer: 1, createdAt: -1 });
export const CustomerNote = define('CustomerNote', note, 'customerNotes');

export const MessageTemplate = define('MessageTemplate', new Schema({
  name: { type: String, required: true, unique: true }, body: { type: String, required: true },
  category: { type: String, enum: TEMPLATE_CATEGORIES, default: 'Marketing' }, active: { type: Boolean, default: true },
}, { timestamps: true }), 'messageTemplates');

const log = new Schema({
  customer: ref('Customer', true), template: ref('MessageTemplate'), templateName: String, category: String, segment: String,
  phone: String, body: { type: String, required: true }, channel: { type: String, default: 'WhatsApp' },
  status: { type: String, enum: MESSAGE_STATUSES, default: 'Prepared' }, openedAt: Date, confirmedAt: Date, note: String,
  invoice: ref('Invoice'), createdBy: ref('User'), username: String,
}, { timestamps: true });
log.index({ customer: 1, createdAt: -1 });
log.index({ status: 1, createdAt: -1 });
export const MessageLog = define('MessageLog', log, 'messageLogs');

const task = new Schema({
  title: { type: String, required: true }, notes: String, customer: ref('Customer'), lead: ref('Lead'),
  dueDate: { type: String, required: true }, assignedTo: ref('User'), status: { type: String, enum: ['Open', 'Done', 'Cancelled'], default: 'Open' },
  outcome: String, completedAt: Date, completedBy: ref('User'), createdBy: ref('User'),
}, { timestamps: true });
task.index({ status: 1, dueDate: 1 });
task.index({ customer: 1 });
export const Task = define('Task', task, 'tasks');
