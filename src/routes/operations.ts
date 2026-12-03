import { Router } from 'express';
import * as c from '../controllers/operations';
import { can } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { idParam } from '../validators/common';
import * as v from '../validators/operations';

const r = Router();
const params = validate({ params: idParam });

r.get('/appointments', can('appointments.view', 'appointments.view_own'), validate({ query: v.apptList }), c.listAppointments);
r.get('/appointments/availability', can('appointments.view', 'appointments.create'), validate({ query: v.availability }), c.availability);
r.post('/appointments', can('appointments.create'), validate({ body: v.apptCreate }), c.createAppointment);
r.get('/appointments/:id', can('appointments.view', 'appointments.view_own'), params, c.getAppointment);
r.put('/appointments/:id', can('appointments.edit'), params, validate({ body: v.apptUpdate }), c.updateAppointment);
r.post('/appointments/:id/reschedule', can('appointments.edit'), params, validate({ body: v.apptReschedule }), c.reschedule);
r.post('/appointments/:id/status', can('appointments.edit', 'appointments.cancel'), params, validate({ body: v.apptStatus }), c.setStatus);

r.get('/visits', can('visits.view', 'visits.view_own'), validate({ query: v.visitList }), c.listVisits);
r.post('/visits', can('visits.create'), validate({ body: v.visitCreate }), c.createVisit);
r.get('/visits/:id', can('visits.view', 'visits.view_own'), params, c.getVisit);
r.patch('/visits/:id', can('visits.edit'), params, validate({ body: v.visitUpdate }), c.updateVisit);
r.post('/visits/:id/lines/:line/status', can('visits.edit', 'visits.update_own'), params, validate({ body: v.lineStatus }), c.lineStatus);
r.post('/visits/:id/complete', can('visits.edit'), params, c.completeVisit);
r.post('/visits/:id/cancel', can('visits.edit'), params, validate({ body: v.reason }), c.cancelVisit);
export default r;
