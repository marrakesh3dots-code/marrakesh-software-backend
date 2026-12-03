import type { Request, Response } from 'express';
import { SUPER_ADMIN, PERMISSIONS } from '../constants/permissions';
import { has } from '../middleware/auth';
import { AuditLog, Role, Session, User } from '../models';
import { audit, diff } from '../services/audit';
import { checkPassword, hashPassword, revokeSessions } from '../services/auth';
import type { Actor } from '../types';
import { badRequest, conflict, forbidden, notFound } from '../utils/errors';
import { contains, created, ok, paginate } from '../utils/http';

/** Nobody can grant, or control an account holding, permissions they do not have. */
async function grantable(actor: Actor, roleId: string) {
  const role = await Role.findById(roleId).lean();
  if (!role) throw notFound('Role');
  if (!actor.isSuper && role.permissions.some((p: string) => p === '*' || !has(actor, p))) throw forbidden('That role has more access than yours');
  return role;
}
async function lastSuper(userId: string) {
  const role = await Role.findOne({ name: SUPER_ADMIN }).lean();
  const others = await User.countDocuments({ role: role._id, active: true, _id: { $ne: userId } });
  return { isSuper: !!(await User.exists({ _id: userId, role: role._id })), others };
}

export async function list(req: Request, res: Response) {
  const q = req.valid.query;
  const f: any = {};
  if (q.q) f.$or = [{ name: contains(q.q) }, { email: contains(q.q) }];
  if (q.active !== undefined) f.active = q.active;
  const r = await paginate(User, f, q, { populate: { path: 'role', select: 'name' }, sortable: ['name', 'lastLoginAt'], sort: { name: 1 } });
  ok(res, r.items, 'OK', r.meta);
}
/** Names only, for assignment pickers. */
export async function options(_req: Request, res: Response) {
  ok(res, await User.find({ active: true }).select('name').sort({ name: 1 }).lean());
}
export async function create(req: Request, res: Response) {
  const { password, ...b } = req.valid.body;
  await grantable(req.user, b.role);
  checkPassword(password, b.email, 'password');
  const u = await User.create({ ...b, passwordHash: await hashPassword(password), mustChangePassword: true, createdBy: req.user.id });
  await audit(req.user, { action: 'user.created', module: 'Users', recordId: u._id, recordLabel: u.email, new: b });
  created(res, { _id: u._id, name: u.name, email: u.email }, 'User created. They will choose a new password at first sign-in.');
}
export async function update(req: Request, res: Response) {
  const { id } = req.valid.params; const b = req.valid.body;
  const before = await User.findById(id).lean();
  if (!before) throw notFound('User');
  await grantable(req.user, String(before.role));
  if (b.role) await grantable(req.user, b.role);
  if (id === req.user.id && (b.active === false || (b.role && b.role !== String(before.role)))) throw badRequest('You cannot change your own role or deactivate yourself');
  const s = await lastSuper(id);
  if (s.isSuper && !s.others && (b.active === false || (b.role && b.role !== String(before.role)))) throw conflict('At least one active Super Admin is required');
  const after = await User.findByIdAndUpdate(id, b, { returnDocument: 'after', runValidators: true }).lean();
  if (b.active === false) await revokeSessions(id);
  await audit(req.user, { action: b.active === false && before.active ? 'user.deactivated' : 'user.updated', module: 'Users', recordId: id, recordLabel: after.email, ...diff(before, after) });
  ok(res, after, 'User saved');
}
export async function resetPassword(req: Request, res: Response) {
  const { id } = req.valid.params;
  const u = await User.findById(id).lean();
  if (!u) throw notFound('User');
  if (id === req.user.id) throw badRequest('Use Change password for your own account');
  await grantable(req.user, String(u.role));
  checkPassword(req.valid.body.password, u.email, 'password');
  await User.updateOne({ _id: id }, { $set: { passwordHash: await hashPassword(req.valid.body.password), mustChangePassword: true, failedLogins: 0 }, $unset: { lockedUntil: 1 } });
  await revokeSessions(id);
  await audit(req.user, { action: 'password.reset_by_admin', module: 'Users', recordId: id, recordLabel: u.email });
  ok(res, {}, 'Password reset. Share it privately; they must change it when they sign in.');
}
export async function activity(req: Request, res: Response) {
  const { id } = req.valid.params;
  const [logs, sessions] = await Promise.all([
    AuditLog.find({ user: id }).sort({ createdAt: -1 }).limit(50).select('action module recordLabel createdAt ip').lean(),
    Session.find({ user: id, revokedAt: null, expiresAt: { $gt: new Date() } }).sort({ lastSeenAt: -1 }).select('ip userAgent lastSeenAt createdAt').lean(),
  ]);
  ok(res, { logs, sessions });
}
export async function signOutAll(req: Request, res: Response) {
  const u = await User.findById(req.valid.params.id).lean();
  if (!u) throw notFound('User');
  await grantable(req.user, String(u.role));
  await revokeSessions(u._id, req.user.sessionId);
  await audit(req.user, { action: 'user.sessions_revoked', module: 'Users', recordId: u._id, recordLabel: u.email });
  ok(res, {}, 'Signed out on all devices');
}

export async function roles(_req: Request, res: Response) {
  const [list, counts] = await Promise.all([Role.find().sort({ isSystem: -1, name: 1 }).lean(), User.aggregate([{ $group: { _id: '$role', n: { $sum: 1 } } }])]);
  const n = new Map(counts.map((c) => [String(c._id), c.n]));
  ok(res, list.map((r: any) => ({ ...r, users: n.get(String(r._id)) ?? 0 })), 'OK', { permissions: PERMISSIONS });
}
function checkGrant(actor: Actor, permissions: string[]) {
  if (!actor.isSuper && permissions.some((p) => !has(actor, p))) throw forbidden('You can only grant permissions you hold');
}
export async function createRole(req: Request, res: Response) {
  checkGrant(req.user, req.valid.body.permissions);
  const r = await Role.create(req.valid.body);
  await audit(req.user, { action: 'role.created', module: 'Permissions', recordId: r._id, recordLabel: r.name, new: req.valid.body });
  created(res, r, 'Role created');
}
export async function updateRole(req: Request, res: Response) {
  const before = await Role.findById(req.valid.params.id).lean();
  if (!before) throw notFound('Role');
  if (before.permissions.includes('*')) throw forbidden('The Super Admin role cannot be changed');
  if (!req.user.isSuper && String(before._id) === req.user.roleId) throw forbidden('You cannot change your own role');
  checkGrant(req.user, [...before.permissions, ...req.valid.body.permissions]);
  const b = before.isSystem ? { ...req.valid.body, name: before.name } : req.valid.body;
  const after = await Role.findByIdAndUpdate(before._id, b, { returnDocument: 'after', runValidators: true }).lean();
  await audit(req.user, { action: 'permissions.changed', module: 'Permissions', recordId: before._id, recordLabel: after.name, ...diff(before, after) });
  ok(res, after, 'Role saved');
}
export async function deleteRole(req: Request, res: Response) {
  const r = await Role.findById(req.valid.params.id).lean();
  if (!r) throw notFound('Role');
  if (r.isSystem) throw badRequest('Built-in roles cannot be deleted');
  checkGrant(req.user, r.permissions);
  if (await User.exists({ role: r._id })) throw conflict('Move users to another role first');
  await Role.deleteOne({ _id: r._id });
  await audit(req.user, { action: 'role.deleted', module: 'Permissions', recordId: r._id, recordLabel: r.name, old: r });
  ok(res, {}, 'Role deleted');
}
