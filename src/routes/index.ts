import { Router } from 'express';
import * as crm from '../controllers/crm';
import * as fin from '../controllers/finance';
import { authenticate, passwordChanged } from '../middleware/auth';
import { apiLimit, csrf, enquiryLimit } from '../middleware/security';
import { validate } from '../middleware/validate';
import { enquiry } from '../validators/crm';
import admin from './admin';
import auth from './auth';
import catalogue from './catalogue';
import crmRoutes from './crm';
import finance from './finance';
import insights from './insights';
import operations from './operations';

const r = Router();
r.use(apiLimit);
// Server-to-server and token-only endpoints carry no session cookie, so they sit before the CSRF check.
r.post('/public/enquiries', enquiryLimit, crm.enquiryKey, validate({ body: enquiry }), crm.enquiry);
r.get('/public/invoices/:token', enquiryLimit, fin.publicPdf);
r.use(csrf);
r.use('/auth', auth);
r.use(authenticate, passwordChanged);
r.use(admin, crmRoutes, catalogue, operations, finance, insights);
export default r;
