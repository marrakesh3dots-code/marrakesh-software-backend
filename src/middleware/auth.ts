import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { Session, User } from '../models';
import type { Actor } from '../types';
import { forbidden, unauthorized } from '../utils/errors';

export const COOKIE = 'mkerp_session';
const TOUCH_MS = 60_000;

/** Verifies the signed cookie against a live session and an active user on every request. */
export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  const token = req.cookies?.[COOKIE];
  if (!token) throw unauthorized();
  let sid: string;
  try {
    sid = (jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] }) as any).sid;
  } catch {
    throw unauthorized('Your session has expired. Please sign in again.');
  }
  const session = await Session.findOne({ _id: sid, revokedAt: null, expiresAt: { $gt: new Date() } }).lean();
  if (!session) throw unauthorized('Your session has expired. Please sign in again.');
  const user = await User.findById(session.user).populate('role').lean();
  if (!user || !user.active || !user.role) throw unauthorized('This account is not active');
  if (Date.now() - new Date(session.lastSeenAt).getTime() > TOUCH_MS) await Session.updateOne({ _id: sid }, { lastSeenAt: new Date() });
  req.user = toActor(user, String(session._id), req.ip);
  next();
}

export function toActor(user: any, sessionId: string, ip?: string): Actor {
  const permissions: string[] = user.role.permissions ?? [];
  return {
    id: String(user._id), name: user.name, email: user.email, roleId: String(user.role._id), roleName: user.role.name, permissions,
    isSuper: permissions.includes('*'), mustChangePassword: !!user.mustChangePassword, sessionId, ip,
  };
}

/** Blocks everything except account endpoints until a forced password change is done. */
export function passwordChanged(req: Request, _res: Response, next: NextFunction) {
  if (req.user.mustChangePassword) throw forbidden('Change your password to continue', 'PASSWORD_CHANGE_REQUIRED');
  next();
}

export const has = (u: Actor, p: string) => u.isSuper || u.permissions.includes(p);
export const hasAny = (u: Actor, ...p: string[]) => p.some((x) => has(u, x));
/** Passes when the user holds any of the listed permissions. */
export const can = (...perms: string[]) => (req: Request, _res: Response, next: NextFunction) => {
  if (!hasAny(req.user, ...perms)) throw forbidden();
  next();
};
