import * as webpush from 'web-push';
import { env } from '../config/env';
import { logger } from '../config/logger';
import { Notification, PushSubscription, Role, User } from '../models';

export const pushEnabled = !!(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY);
if (pushEnabled) webpush.setVapidDetails(env.VAPID_SUBJECT, env.VAPID_PUBLIC_KEY!, env.VAPID_PRIVATE_KEY!);

type Note = { type: string; title: string; body?: string; link?: string };

/** Push payloads carry the title only, so no customer details appear on a lock screen. */
async function push(userIds: string[], n: Note) {
  if (!pushEnabled) return;
  const subs = await PushSubscription.find({ user: { $in: userIds } }).lean();
  await Promise.all(subs.map(async (s: any) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: s.keys }, JSON.stringify({ title: n.title, link: n.link ?? '/' }));
    } catch (err: any) {
      if (err?.statusCode === 404 || err?.statusCode === 410) await PushSubscription.deleteOne({ _id: s._id });
      else logger.warn({ status: err?.statusCode }, 'Push failed');
    }
  }));
}

export async function notifyUsers(ids: unknown[], n: Note) {
  const users = [...new Set(ids.filter(Boolean).map(String))];
  if (!users.length) return;
  await Notification.insertMany(users.map((user) => ({ user, ...n })));
  void push(users, n).catch((err) => logger.warn({ err }, 'Push failed'));
}

/** Notifies active users whose role grants the permission. */
export async function notifyPermission(permission: string, n: Note) {
  const roles = await Role.find({ permissions: { $in: ['*', permission] } }).distinct('_id');
  await notifyUsers(await User.find({ role: { $in: roles }, active: true }).distinct('_id'), n);
}
