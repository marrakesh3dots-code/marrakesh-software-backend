import { Schema } from 'mongoose';
import { define, ref } from './base';

export const User = define('User', new Schema({
  name: { type: String, required: true, trim: true },
  email: { type: String, required: true, lowercase: true, trim: true, unique: true },
  phone: String,
  passwordHash: { type: String, required: true, select: false },
  role: ref('Role', true),
  active: { type: Boolean, default: true },
  mustChangePassword: { type: Boolean, default: false },
  lastLoginAt: Date,
  failedLogins: { type: Number, default: 0, select: false },
  lockedUntil: { type: Date, select: false },
  resetTokenHash: { type: String, select: false },
  resetTokenExpires: { type: Date, select: false },
  createdBy: ref('User'),
}, { timestamps: true }), 'users');

export const Role = define('Role', new Schema({
  name: { type: String, required: true, unique: true, trim: true },
  description: String,
  permissions: { type: [String], default: [] },
  isSystem: { type: Boolean, default: false },
}, { timestamps: true }), 'roles');

export const Permission = define('Permission', new Schema({ key: { type: String, unique: true, required: true }, label: String, group: String }), 'permissions');

const session = new Schema({
  user: ref('User', true), ip: String, userAgent: String, lastSeenAt: { type: Date, default: Date.now },
  expiresAt: { type: Date, required: true }, revokedAt: Date,
}, { timestamps: true });
session.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
session.index({ user: 1, revokedAt: 1 });
export const Session = define('Session', session, 'sessions');

const push = new Schema({ user: ref('User', true), endpoint: { type: String, unique: true, required: true }, keys: { p256dh: String, auth: String } }, { timestamps: true });
push.index({ user: 1 });
export const PushSubscription = define('PushSubscription', push, 'pushSubscriptions');

const notification = new Schema({
  user: ref('User', true), type: { type: String }, title: { type: String, required: true }, body: String, link: String, readAt: Date,
  createdAt: { type: Date, default: Date.now },
});
notification.index({ user: 1, readAt: 1, createdAt: -1 });
notification.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 86400 });
export const Notification = define('Notification', notification, 'notifications');
