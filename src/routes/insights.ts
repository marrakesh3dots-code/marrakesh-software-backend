import { Router } from 'express';
import { z } from 'zod';
import * as c from '../controllers/insights';
import * as m from '../controllers/retention';
import { can } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { dates, idParam, page } from '../validators/common';
import * as v from '../validators/crm';

const r = Router();
const params = validate({ params: idParam });
const report = z.object({ ...dates, q: page.q, sort: page.sort, order: page.order, type: z.enum(['csv', 'pdf']).default('csv') });

r.get('/dashboard', can('dashboard.view'), validate({ query: z.object(dates) }), c.getDashboard);
r.get('/reports', can('reports.view'), c.catalogue);
r.get('/reports/:key', can('reports.view'), validate({ query: report }), c.getReport);
r.get('/reports/:key/export', can('reports.export'), validate({ query: report }), c.exportReport);

r.get('/retention/segments', can('retention.view'), m.segments);
r.get('/retention/customers', can('retention.view'), validate({ query: v.segment }), m.segment);
r.get('/templates', can('retention.view', 'retention.send'), m.templates);
r.post('/templates', can('retention.templates'), validate({ body: v.template }), m.createTemplate);
r.put('/templates/:id', can('retention.templates'), params, validate({ body: v.template }), m.updateTemplate);
r.delete('/templates/:id', can('retention.templates'), params, m.deleteTemplate);
r.get('/messages', can('retention.view'), validate({ query: v.messageList }), m.messages);
r.post('/messages/prepare', can('retention.send'), validate({ body: v.prepare }), m.prepare);
r.post('/messages/:id/status', can('retention.send', 'invoices.view'), params, validate({ body: v.messageStatus }), m.setStatus);
export default r;
