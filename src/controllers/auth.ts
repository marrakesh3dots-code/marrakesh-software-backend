import type { Request, Response } from 'express';
import { env } from '../config/env';
import { COOKIE, toActor } from '../middleware/auth';
import { Session, Staff, User } from '../models';
import { audit } from '../services/audit';
import * as auth from '../services/auth';
import { pushEnabled } from '../services/notifications';
import { getSettings } from '../services/settings';
import { mailEnabled } from '../services/mail';
import { notFound } from '../utils/errors';
import { ok } from '../utils/http';

/** True when an allowed frontend on another host (e.g. GitHub Pages) made the request. */
const crossSite = (req: Request) => {
  const origin = req.get('origin');
  if (!origin || !env.origins.includes(origin)) return false;
  try { return new URL(origin).hostname !== req.hostname; } catch { return false; }
};
// Browsers only keep a cookie for a frontend on another site with SameSite=None and Secure, so such requests get that.
const cookie = (req: Request) => {
  const sameSite = crossSite(req) ? 'none' : env.COOKIE_SAMESITE;
  return { httpOnly: true, secure: env.isProd || sameSite === 'none', sameSite, path: '/api' } as const;
};

async function profile(a: any) {
  const [s, staff] = await Promise.all([getSettings(), Staff.findOne({ user: a.id }).select('name code').lean()]);
  return {
    id: a.id, name: a.name, email: a.email, role: a.roleName, permissions: a.permissions, isSuper: a.isSuper, mustChangePassword: a.mustChangePassword, staff,
    app: {
      salonName: s.salon.name, logo: s.salon.logo, loyaltyEnabled: s.loyalty.enabled, taxEnabled: s.tax.enabled, slotInterval: s.appointment.slotInterval,
      businessHours: s.salon.businessHours, maxDiscountPercent: s.invoice.maxDiscountPercent, mailEnabled: mailEnabled(), vapidKey: pushEnabled ? env.VAPID_PUBLIC_KEY : null,
      retention: s.retention, pointValue: s.loyalty.pointValue,
    },
  };
}

export async function login(req: Request, res: Response) {
  const { email, password } = req.valid.body;
  const r = await auth.login(email, password, req.ip, req.get('user-agent'));
  const actor = toActor(r.user, r.sessionId, req.ip);
  await audit(actor, { action: 'login', module: 'Users', recordId: actor.id, recordLabel: actor.email });
  res.cookie(COOKIE, r.token, { ...cookie(req), expires: r.expiresAt });
  // A frontend on another site also gets the token, because browsers that block third-party cookies never send the cookie.
  ok(res, { ...(await profile(actor)), ...(crossSite(req) ? { token: r.token } : {}) }, 'Signed in');
}
export async function logout(req: Request, res: Response) {
  await Session.updateOne({ _id: req.user.sessionId }, { revokedAt: new Date() });
  res.clearCookie(COOKIE, cookie(req));
  ok(res, {}, 'Signed out');
}
export const me = async (req: Request, res: Response) => ok(res, await profile(req.user));
export async function changePassword(req: Request, res: Response) {
  await auth.changePassword(req.user, req.valid.body.currentPassword, req.valid.body.newPassword);
  ok(res, {}, 'Password changed');
}
export async function forgot(req: Request, res: Response) {
  await auth.forgotPassword(req.valid.body.email);
  ok(res, {}, 'If that account exists, reset instructions are on the way. If nothing arrives, ask your administrator to reset it.');
}
export async function reset(req: Request, res: Response) {
  await auth.resetPassword(req.valid.body.token, req.valid.body.newPassword);
  ok(res, {}, 'Password reset. You can sign in now.');
}
export async function sessions(req: Request, res: Response) {
  const list = await Session.find({ user: req.user.id, revokedAt: null, expiresAt: { $gt: new Date() } }).sort({ lastSeenAt: -1 }).lean();
  ok(res, list.map((s: any) => ({ ...s, current: String(s._id) === req.user.sessionId })));
}
export async function revokeSession(req: Request, res: Response) {
  const r = await Session.updateOne({ _id: req.valid.params.id, user: req.user.id }, { revokedAt: new Date() });
  if (!r.matchedCount) throw notFound('Session');
  ok(res, {}, 'Session signed out');
}
export async function updateProfile(req: Request, res: Response) {
  await User.updateOne({ _id: req.user.id }, { name: req.valid.body.name });
  ok(res, {}, 'Profile updated');
}
