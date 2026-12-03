import { Router } from 'express';
import * as c from '../controllers/crm';
import { can } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { idParam } from '../validators/common';
import * as v from '../validators/crm';

const r = Router();
const params = validate({ params: idParam });

r.get('/leads', can('leads.view'), validate({ query: v.leadList }), c.listLeads);
r.get('/leads/summary', can('leads.view'), c.leadSummary);
r.post('/leads', can('leads.create'), validate({ body: v.leadCreate }), c.createLead);
r.get('/leads/:id', can('leads.view'), params, c.getLead);
r.patch('/leads/:id', can('leads.edit'), params, validate({ body: v.leadUpdate }), c.updateLead);
r.post('/leads/:id/contact', can('leads.edit'), params, validate({ body: v.leadContact }), c.contactLead);
r.post('/leads/:id/notes', can('leads.edit'), params, validate({ body: v.leadNote }), c.noteLead);
r.post('/leads/:id/convert', can('leads.edit'), can('customers.create'), params, c.convertLead);

r.get('/customers', can('customers.view'), validate({ query: v.customerList }), c.listCustomers);
r.get('/customers/search', can('customers.view'), validate({ query: v.customerSearch }), c.searchCustomers);
r.get('/customers/duplicates', can('customers.merge'), c.duplicates);
r.get('/customers/export', can('customers.export'), validate({ query: v.customerList }), c.exportCustomers);
r.post('/customers', can('customers.create'), validate({ body: v.customerCreate }), c.createCustomer);
r.post('/customers/merge', can('customers.merge'), validate({ body: v.merge }), c.merge);
r.get('/customers/:id', can('customers.view'), params, c.getCustomer);
r.patch('/customers/:id', can('customers.edit'), params, validate({ body: v.customerUpdate }), c.updateCustomer);
r.get('/customers/:id/timeline', can('customers.view'), params, c.timeline);
r.get('/customers/:id/services', can('customers.view'), params, c.customerServices);
r.get('/customers/:id/notes', can('customers.view'), params, c.notes);
r.post('/customers/:id/notes', can('customers.edit'), params, validate({ body: v.note }), c.addNote);

r.get('/tasks', can('retention.view', 'leads.view'), validate({ query: v.taskList }), c.listTasks);
r.post('/tasks', can('retention.view', 'leads.edit', 'customers.edit'), validate({ body: v.taskCreate }), c.createTask);
r.patch('/tasks/:id', can('retention.view', 'leads.edit'), params, validate({ body: v.taskUpdate }), c.updateTask);
export default r;
