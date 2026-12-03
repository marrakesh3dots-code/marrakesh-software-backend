import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { Session, User } from '../models';
import type { Actor } from '../types';
import { AppError, badRequest, fieldError, unauthorized } from '../utils/errors';
import { audit } from './audit';
import { mailEnabled, sendMail } from './mail';
import { notifyPermission } from './notifications';

const COMMON = new Set(['password', 'password1', 'password123', 'marrakesh', 'marrakesh1', 'marrakesh123', 'qwerty123', 'admin12345', 'welcome123', 'salon12345']);

/** Password policy: 10+ characters with letters and numbers, not common and not the email. */
export function checkPassword(pw: string, email = '', field = 'newPassword') {
  const fail = (m: string) => { throw fieldError(field, m); };
  if (pw.length < 10) fail('Use at least 10 characters');
  if (Buffer.byteLength(pw) > 72) fail('Use at most 72 characters');
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) fail('Include both letters and numbers');
  if (COMMON.has(pw.toLowerCase()) || (email && pw.toLowerCase().includes(email.split('@')[0].toLowerCase()))) fail('Choose a password that is harder to guess');
}
export const hashPassword = (pw: string) => bcrypt.hash(pw, env.BCRYPT_ROUNDS);
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const DUMMY = bcrypt.hashSync('timing-equaliser', env.BCRYPT_ROUNDS);

export const revokeSessions = (user: unknown, except?: string) =>
  Session.updateMany({ user, revokedAt: null, ...(except ? { _id: { $ne: except } } : {}) }, { revokedAt: new Date() });

export async function login(email: string, password: string, ip?: string, userAgent?: string) {
  const user = await User.findOne({ email }).select('+passwordHash +failedLogins +lockedUntil').populate('role');
  // Same work and message whether or not the account exists.
  const okPw = await bcrypt.compare(password, user?.passwordHash ?? DUMMY);
  if (!user) throw unauthorized('Email or password is incorrect');
  if (user.lockedUntil && user.lockedUntil > new Date()) throw new AppError(429, 'Too many failed attempts. Try again in 15 minutes.', 'LOCKED');
  if (!okPw) {
    const u = await User.findOneAndUpdate({ _id: user._id }, { $inc: { failedLogins: 1 } }, { returnDocument: 'after' }).select('+failedLogins').lean();
    if (u.failedLogins >= 8) await User.updateOne({ _id: user._id }, { lockedUntil: new Date(Date.now() + 15 * 60_000), failedLogins: 0 });
    throw unauthorized('Email or password is incorrect');
  }
  if (!user.active) throw unauthorized('This account has been deactivated. Contact your administrator.');
  await User.updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date(), failedLogins: 0 }, $unset: { lockedUntil: 1 } });
  const expiresAt = new Date(Date.now() + env.SESSION_HOURS * 3_600_000);
  const session = await Session.create({ user: user._id, ip, userAgent: userAgent?.slice(0, 200), expiresAt });
  const token = jwt.sign({ sid: String(session._id) }, env.JWT_SECRET, { expiresIn: env.SESSION_HOURS * 3600 });
  return { token, expiresAt, user, sessionId: String(session._id) };
}

export async function changePassword(actor: Actor, current: string, next: string) {
  const user = await User.findById(actor.id).select('+passwordHash');
  if (!(await bcrypt.compare(current, user.passwordHash))) throw fieldError('currentPassword', 'Current password is incorrect');
  if (current === next) throw fieldError('newPassword', 'Choose a different password');
  checkPassword(next, user.email);
  await User.updateOne({ _id: user._id }, { passwordHash: await hashPassword(next), mustChangePassword: false });
  await revokeSessions(user._id, actor.sessionId);
  await audit(actor, { action: 'password.changed', module: 'Users', recordId: user._id, recordLabel: user.email });
}

/** Emails a one-hour link, or alerts administrators when email is not configured. Never reveals whether the account exists. */
export async function forgotPassword(email: string) {
  const user = await User.findOne({ email, active: true });
  if (!user) return;
  if (!mailEnabled()) {
    await notifyPermission('users.manage', { type: 'password', title: 'Password reset requested', body: `${user.name} asked for a password reset`, link: '/users' });
    return;
  }
  const token = crypto.randomBytes(32).toString('hex');
  await User.updateOne({ _id: user._id }, { resetTokenHash: sha(token), resetTokenExpires: new Date(Date.now() + 3_600_000) });
  await sendMail({
    to: user.email, subject: 'Reset your Marrakesh ERP password',
    text: `Hello ${user.name},\n\nUse this link within one hour to choose a new password:\n${env.APP_URL}/reset-password?token=${token}\n\nIgnore this email if you did not ask for it.`,
  });
}

export async function resetPassword(token: string, next: string) {
  const user = await User.findOne({ resetTokenHash: sha(token), resetTokenExpires: { $gt: new Date() }, active: true });
  if (!user) throw badRequest('This reset link is invalid or has expired', 'RESET_INVALID');
  checkPassword(next, user.email);
  const r = await User.updateOne(
    { _id: user._id, resetTokenHash: sha(token) },
    { $set: { passwordHash: await hashPassword(next), mustChangePassword: false, failedLogins: 0 }, $unset: { resetTokenHash: 1, resetTokenExpires: 1, lockedUntil: 1 } },
  );
  if (!r.modifiedCount) throw badRequest('This reset link has already been used', 'RESET_INVALID');
  await revokeSessions(user._id);
  await audit(null, { action: 'password.reset', module: 'Users', recordId: user._id, recordLabel: user.email });
}
