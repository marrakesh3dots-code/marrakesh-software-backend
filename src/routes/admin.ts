import { Router } from 'express';
import * as c from '../controllers/admin';
import * as u from '../controllers/users';
import { can } from '../middleware/auth';
import { imageUpload } from '../middleware/security';
import { validate } from '../middleware/validate';
import * as v from '../validators/admin';
import { idParam } from '../validators/common';

const r = Router();
const params = validate({ params: idParam });

r.get('/users/options', can('leads.assign', 'leads.view', 'retention.view', 'staff.manage', 'audit_logs.view', 'users.manage'), u.options);
r.get('/users', can('users.manage'), validate({ query: v.userList }), u.list);
r.post('/users', can('users.manage'), validate({ body: v.userCreate }), u.create);
r.patch('/users/:id', can('users.manage'), params, validate({ body: v.userUpdate }), u.update);
r.post('/users/:id/reset-password', can('users.manage'), params, validate({ body: v.userPassword }), u.resetPassword);
r.get('/users/:id/activity', can('users.manage'), params, u.activity);
r.post('/users/:id/sign-out', can('users.manage'), params, u.signOutAll);

r.get('/roles', can('roles.manage', 'users.manage'), u.roles);
r.post('/roles', can('roles.manage'), validate({ body: v.role }), u.createRole);
r.put('/roles/:id', can('roles.manage'), params, validate({ body: v.role }), u.updateRole);
r.delete('/roles/:id', can('roles.manage'), params, u.deleteRole);

r.get('/settings', can('settings.manage'), c.getAll);
r.put('/settings/:group', can('settings.manage'), c.save);
r.get('/taxes', can('settings.manage', 'services.manage', 'services.view'), c.taxes);
r.post('/taxes', can('settings.manage'), validate({ body: v.tax }), c.createTax);
r.put('/taxes/:id', can('settings.manage'), params, validate({ body: v.tax }), c.updateTax);
r.put('/taxes/:id/services', can('settings.manage'), params, validate({ body: v.applyTax }), c.applyTax);

r.get('/audit-logs', can('audit_logs.view'), validate({ query: v.auditList }), c.auditLogs);

r.post('/files', can('services.manage', 'staff.manage', 'settings.manage'), imageUpload, c.upload);
r.get('/files/:id', params, c.file);

r.get('/notifications', c.notifications);
r.post('/notifications/read', validate({ body: v.read }), c.readNotifications);
r.post('/push/subscribe', validate({ body: v.subscribe }), c.subscribe);
r.post('/push/unsubscribe', validate({ body: v.unsubscribe }), c.unsubscribe);
export default r;
