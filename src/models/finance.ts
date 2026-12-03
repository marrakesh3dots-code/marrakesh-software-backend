import { Schema } from 'mongoose';
import { INVOICE_STATUSES, LOYALTY_TYPES, PAYMENT_METHODS } from '../constants/enums';
import { appendOnly, define, paise, ref } from './base';

const line = {
  service: ref('Service', true), variant: Schema.Types.ObjectId, category: ref('Category'), categoryName: String, description: String, variantName: String,
  staff: ref('Staff'), staffName: String, qty: Number, listPrice: paise(null), unitPrice: paise(), overrideReason: String,
  gross: paise(), discount: paise(), billDiscount: paise(), loyaltyDiscount: paise(), net: paise(), taxable: paise(), tax: paise(), total: paise(),
  // Complete copy of the tax rule used, so later changes never affect this invoice.
  taxSnapshot: { _id: false, name: String, sac: String, rate: Number, inclusive: Boolean }, loyaltyPoints: { type: Number, default: 0 },
};
const invoice = new Schema({
  number: String, date: Date, customer: ref('Customer', true),
  customerSnapshot: { name: String, phone: String, email: String, address: String, code: String },
  businessSnapshot: Schema.Types.Mixed, visit: ref('Visit'),
  // Set while this invoice is the live bill for a visit; unset on cancellation. Unique, so a visit cannot be billed twice.
  activeVisit: ref('Visit'),
  items: [line],
  subtotal: paise(), itemDiscount: paise(), billDiscount: paise(), discountReason: String, pointsRedeemed: { type: Number, default: 0 }, loyaltyDiscount: paise(),
  taxable: paise(), tax: paise(),
  taxBreakup: [{ _id: false, name: String, sac: String, rate: Number, taxable: Number, components: [{ _id: false, label: String, rate: Number, amount: Number }] }],
  taxPresentation: String, roundOff: { type: Number, default: 0 }, total: paise(), amountPaid: paise(), amountRefunded: paise(), balance: paise(),
  pointsEarned: { type: Number, default: 0 }, pointsReversed: { type: Number, default: 0 }, notes: String,
  status: { type: String, enum: INVOICE_STATUSES, default: 'Issued' }, draftPayload: Schema.Types.Mixed,
  cancelReason: String, cancelledAt: Date, cancelledBy: ref('User'), shareToken: String, shareExpires: Date, idempotencyKey: String, createdBy: ref('User'), createdByName: String,
}, { timestamps: true });
invoice.index({ number: 1 }, { unique: true, partialFilterExpression: { number: { $type: 'string' } } });
invoice.index({ activeVisit: 1 }, { unique: true, partialFilterExpression: { activeVisit: { $type: 'objectId' } } });
invoice.index({ idempotencyKey: 1 }, { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } });
invoice.index({ shareToken: 1 }, { unique: true, partialFilterExpression: { shareToken: { $type: 'string' } } });
invoice.index({ date: -1, status: 1 });
invoice.index({ customer: 1, date: -1 });
invoice.index({ 'items.staff': 1, date: -1 });
export const Invoice = define('Invoice', invoice, 'invoices');

const money = {
  number: { type: String, unique: true, required: true }, invoice: ref('Invoice', true), customer: ref('Customer', true),
  amount: { ...paise(), min: 1 }, method: { type: String, enum: PAYMENT_METHODS, required: true }, reference: String,
  date: { type: Date, default: Date.now }, idempotencyKey: { type: String, required: true, unique: true }, createdBy: ref('User'), createdByName: String,
};
const payment = new Schema(money, { timestamps: true });
payment.index({ date: -1, method: 1 });
payment.index({ invoice: 1 });
payment.index({ customer: 1, date: -1 });
appendOnly(payment, 'Payment');
export const Payment = define('Payment', payment, 'payments');

const refund = new Schema({ ...money, reason: { type: String, required: true } }, { timestamps: true });
refund.index({ date: -1 });
refund.index({ invoice: 1 });
refund.index({ customer: 1 });
appendOnly(refund, 'Refund');
export const Refund = define('Refund', refund, 'refunds');

const loyalty = new Schema({
  customer: ref('Customer', true), type: { type: String, enum: LOYALTY_TYPES, required: true }, points: { type: Number, required: true }, balanceAfter: Number,
  invoice: ref('Invoice'), refund: ref('Refund'), expiresAt: Date, reason: String,
  // Deterministic key, e.g. earn:<invoiceId>. Unique, so the same event can never post twice.
  key: { type: String, required: true, unique: true }, createdBy: ref('User'), username: String,
}, { timestamps: { createdAt: true, updatedAt: false } });
loyalty.index({ customer: 1, createdAt: -1 });
loyalty.index({ type: 1, createdAt: -1 });
loyalty.index({ expiresAt: 1 });
appendOnly(loyalty, 'Loyalty ledger');
export const LoyaltyTransaction = define('LoyaltyTransaction', loyalty, 'loyaltyTransactions');
