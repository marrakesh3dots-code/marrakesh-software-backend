import { Router } from 'express';
import { z } from 'zod';
import * as c from '../controllers/catalogue';
import { can } from '../middleware/auth';
import { validate } from '../middleware/validate';
import * as v from '../validators/catalogue';
import { dates, idParam } from '../validators/common';

const r = Router();
const params = validate({ params: idParam });
const see = can('services.view', 'billing.view', 'appointments.create');

r.get('/categories', see, c.tree);
r.post('/categories', can('services.manage'), validate({ body: v.category }), c.categories.create);
r.put('/categories/:id', can('services.manage'), params, validate({ body: v.category }), c.categories.update);
r.delete('/categories/:id', can('services.manage'), params, c.categories.remove);
r.post('/subcategories', can('services.manage'), validate({ body: v.subcategory }), c.subcategories.create);
r.put('/subcategories/:id', can('services.manage'), params, validate({ body: v.subcategory }), c.subcategories.update);
r.delete('/subcategories/:id', can('services.manage'), params, c.subcategories.remove);
r.get('/services', see, validate({ query: v.serviceList }), c.listServices);
r.get('/services/:id', see, params, c.getService);
r.post('/services', can('services.manage'), validate({ body: v.service }), c.createService);
r.put('/services/:id', can('services.manage'), params, validate({ body: v.service }), c.updateService);

r.get('/staff', can('staff.view'), validate({ query: v.staffList }), c.listStaff);
r.get('/staff/options', can('staff.view', 'appointments.view', 'appointments.create', 'billing.view', 'visits.view'), c.staffOptions);
r.post('/staff', can('staff.manage'), validate({ body: v.staff }), c.createStaff);
r.get('/staff/:id', can('staff.view'), params, c.getStaff);
r.put('/staff/:id', can('staff.manage'), params, validate({ body: v.staff }), c.updateStaff);
r.get('/staff/:id/performance', can('staff.view'), params, validate({ query: z.object(dates) }), c.performance);
export default r;
