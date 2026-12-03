import { Schema } from 'mongoose';
import { APPT_SOURCES, APPT_STATUSES, LINE_STATUSES, VISIT_STATUSES } from '../constants/enums';
import { define, paise, ref } from './base';

const appt = new Schema({
  code: { type: String, unique: true, required: true }, customer: ref('Customer', true), lead: ref('Lead'),
  date: { type: String, required: true }, start: { type: Date, required: true }, end: { type: Date, required: true },
  services: [{
    service: ref('Service', true), variant: Schema.Types.ObjectId, name: String, variantName: String, duration: Number, price: paise(null),
    staff: ref('Staff'), start: Date, end: Date,
  }],
  notes: String, source: { type: String, enum: APPT_SOURCES, default: 'Receptionist' }, status: { type: String, enum: APPT_STATUSES, default: 'Confirmed' },
  cancelReason: String, history: [{ _id: false, at: Date, user: String, action: { type: String }, detail: String }],
  checkedInAt: Date, completedAt: Date, visit: ref('Visit'), reminderSentAt: Date, createdBy: ref('User'),
}, { timestamps: true });
appt.index({ date: 1, 'services.staff': 1 });
appt.index({ 'services.staff': 1, start: 1, end: 1 });
appt.index({ customer: 1, start: -1 });
appt.index({ status: 1, start: 1 });
export const Appointment = define('Appointment', appt, 'appointments');

const visit = new Schema({
  code: { type: String, unique: true, required: true }, customer: ref('Customer', true), appointment: ref('Appointment'),
  date: { type: String, required: true }, startedAt: { type: Date, default: Date.now }, completedAt: Date,
  services: [{
    service: ref('Service', true), variant: Schema.Types.ObjectId, name: String, variantName: String, staff: ref('Staff'), duration: Number,
    qty: { type: Number, default: 1 }, price: paise(null), status: { type: String, enum: LINE_STATUSES, default: 'Pending' }, startedAt: Date, completedAt: Date,
  }],
  status: { type: String, enum: VISIT_STATUSES, default: 'Open' }, invoice: ref('Invoice'), billAmount: paise(), paymentStatus: { type: String, default: 'Not Billed' },
  pointsEarned: { type: Number, default: 0 }, pointsRedeemed: { type: Number, default: 0 }, nextVisitDate: String,
  feedback: { rating: { type: Number, min: 1, max: 5 }, comment: String }, notes: String, createdBy: ref('User'),
}, { timestamps: true });
// One visit per appointment, enforced by the database.
visit.index({ appointment: 1 }, { unique: true, partialFilterExpression: { appointment: { $type: 'objectId' } } });
visit.index({ customer: 1, date: -1 });
visit.index({ date: -1 });
visit.index({ 'services.staff': 1 });
export const Visit = define('Visit', visit, 'visits');
