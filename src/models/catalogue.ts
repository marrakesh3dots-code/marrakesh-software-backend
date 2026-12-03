import { Schema } from 'mongoose';
import { define, paise, ref } from './base';

export const Category = define('Category', new Schema({
  name: { type: String, required: true, unique: true, trim: true }, description: String, image: String,
  order: { type: Number, default: 0 }, active: { type: Boolean, default: true },
}, { timestamps: true }), 'categories');

const sub = new Schema({
  category: ref('Category', true), name: { type: String, required: true, trim: true }, description: String,
  order: { type: Number, default: 0 }, active: { type: Boolean, default: true },
}, { timestamps: true });
sub.index({ category: 1, name: 1 }, { unique: true });
export const Subcategory = define('Subcategory', sub, 'subcategories');

const service = new Schema({
  name: { type: String, required: true, trim: true }, category: ref('Category', true), subcategory: ref('Subcategory'),
  description: String, image: String,
  // A null price means "not configured yet": the service cannot be billed without an authorised price.
  price: paise(null), promoPrice: paise(null), promoFrom: String, promoTo: String,
  duration: { type: Number, default: 30, min: 5 },
  variants: [{ name: { type: String, required: true }, price: paise(null), duration: Number }],
  loyaltyPoints: { type: Number, default: 0, min: 0 }, tax: ref('TaxConfig'), order: { type: Number, default: 0 }, active: { type: Boolean, default: true },
}, { timestamps: true });
service.index({ category: 1, order: 1 });
service.index({ name: 1 });
export const Service = define('Service', service, 'services');

export const TaxConfig = define('TaxConfig', new Schema({
  name: { type: String, required: true, unique: true }, sac: String, inclusive: { type: Boolean, default: false },
  // Rate history: the latest effective date on or before the invoice date applies.
  rates: [{ _id: false, rate: { type: Number, min: 0, max: 100, required: true }, effectiveFrom: { type: String, required: true } }],
  active: { type: Boolean, default: true },
}, { timestamps: true }), 'taxConfigs');

const staff = new Schema({
  code: { type: String, unique: true, required: true }, name: { type: String, required: true, trim: true }, phone: String, email: String,
  designation: String, joiningDate: String, image: String, skills: [String],
  allServices: { type: Boolean, default: false }, services: [ref('Service')],
  workingHours: [{ _id: false, day: { type: Number, min: 0, max: 6 }, start: String, end: String, off: Boolean }],
  leaves: [{ from: String, to: String, reason: String }],
  status: { type: String, enum: ['Active', 'On Leave', 'Inactive'], default: 'Active' }, user: ref('User'), color: String,
  // Bumped inside every booking transaction so concurrent bookings for one person conflict and retry.
  bookingVersion: { type: Number, default: 0, select: false },
}, { timestamps: true });
staff.index({ user: 1 }, { unique: true, partialFilterExpression: { user: { $type: 'objectId' } } });
export const Staff = define('Staff', staff, 'staff');
