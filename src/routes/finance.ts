import { Router } from 'express';
import * as c from '../controllers/finance';
import { can } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { idParam } from '../validators/common';
import * as v from '../validators/operations';

const r = Router();
const params = validate({ params: idParam });

r.post('/billing/quote', can('billing.view', 'billing.create'), validate({ body: v.quote }), c.quote);
r.post('/invoices', can('billing.create'), validate({ body: v.invoiceCreate }), c.issue);
r.post('/invoices/draft', can('billing.create'), validate({ body: v.draft }), c.saveDraft);
r.delete('/invoices/draft/:id', can('billing.create'), params, c.deleteDraft);
r.get('/invoices', can('invoices.view'), validate({ query: v.invoiceList }), c.listInvoices);
r.get('/invoices/:id', can('invoices.view'), params, c.getInvoice);
r.get('/invoices/:id/pdf', can('invoices.view'), params, c.pdf);
r.post('/invoices/:id/share', can('invoices.view'), params, c.share);
r.post('/invoices/:id/email', can('invoices.view'), params, validate({ body: v.emailInvoice }), c.email);
r.post('/invoices/:id/cancel', can('invoices.cancel'), params, validate({ body: v.reason }), c.cancel);
r.post('/invoices/:id/refund', can('payments.refund'), params, validate({ body: v.refund }), c.refund);
r.get('/payments', can('payments.view'), validate({ query: v.paymentList }), c.listPayments);
r.post('/payments', can('payments.record'), validate({ body: v.paymentCreate }), c.pay);

r.get('/loyalty/transactions', can('loyalty.view'), validate({ query: v.loyaltyList }), c.loyaltyList);
r.get('/loyalty/summary', can('loyalty.view'), c.loyaltySummary);
r.get('/loyalty/balances', can('loyalty.view'), validate({ query: v.balances }), c.loyaltyBalances);
r.post('/loyalty/adjust', can('loyalty.adjust'), validate({ body: v.loyaltyAdjust }), c.loyaltyAdjust);
export default r;
