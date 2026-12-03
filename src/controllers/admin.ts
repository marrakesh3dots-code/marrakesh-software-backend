import type { Request, Response } from 'express';
import sharp from 'sharp';
import { AuditLog, FileAsset, Notification, PushSubscription, TaxConfig, Service } from '../models';
import { audit, diff } from '../services/audit';
import { DEFAULTS, getSettings, saveSettings, settingsSchemas, type SettingsGroup } from '../services/settings';
import { AppError, badRequest, notFound } from '../utils/errors';
import { contains, created, ok, paginate } from '../utils/http';
import { range } from '../utils/dates';

export const getAll = async (_req: Request, res: Response) => ok(res, await getSettings());
export async function save(req: Request, res: Response) {
  const group = req.params.group as SettingsGroup;
  if (!(group in DEFAULTS)) throw notFound('Settings group');
  const r = settingsSchemas[group].safeParse(req.body);
  if (!r.success) throw new AppError(422, r.error.issues[0].message, 'VALIDATION', Object.fromEntries(r.error.issues.map((i) => [i.path.join('.'), [i.message]])));
  if (group === 'tax' && (r.data as any).defaultTax && !(await TaxConfig.exists({ _id: (r.data as any).defaultTax }))) throw badRequest('That tax does not exist');
  ok(res, await saveSettings(group, r.data, req.user), 'Settings saved');
}

export const taxes = async (_req: Request, res: Response) => ok(res, await TaxConfig.find().sort({ name: 1 }).lean());
export async function createTax(req: Request, res: Response) {
  const t = await TaxConfig.create(req.valid.body);
  await audit(req.user, { action: 'tax.created', module: 'Settings', recordId: t._id, recordLabel: t.name, new: req.valid.body });
  created(res, t, 'Tax created');
}
export async function updateTax(req: Request, res: Response) {
  const before = await TaxConfig.findById(req.valid.params.id).lean();
  if (!before) throw notFound('Tax');
  const after = await TaxConfig.findByIdAndUpdate(before._id, req.valid.body, { returnDocument: 'after', runValidators: true }).lean();
  await audit(req.user, { action: 'tax.updated', module: 'Settings', recordId: before._id, recordLabel: after.name, ...diff(before, after) });
  ok(res, after, 'Tax saved. Existing invoices are unchanged.');
}
/** Sets one tax on the chosen services. */
export async function applyTax(req: Request, res: Response) {
  const t = await TaxConfig.findById(req.valid.params.id).lean();
  if (!t) throw notFound('Tax');
  const { services } = req.valid.body;
  await Service.updateMany({ tax: t._id, _id: { $nin: services } }, { $unset: { tax: 1 } });
  await Service.updateMany({ _id: { $in: services } }, { tax: t._id });
  await audit(req.user, { action: 'tax.applied', module: 'Settings', recordId: t._id, recordLabel: t.name, new: { services: services.length } });
  ok(res, {}, 'Applicable services updated');
}

export async function auditLogs(req: Request, res: Response) {
  const q = req.valid.query;
  const f: any = {};
  if (q.module) f.module = q.module;
  if (q.user) f.user = q.user;
  if (q.recordId) f.recordId = q.recordId;
  if (q.from || q.to) { const r = range(q.from ?? '2020-01-01', q.to); f.createdAt = { $gte: r.from, $lt: r.to }; }
  if (q.q) f.$or = [{ action: contains(q.q) }, { username: contains(q.q) }, { recordLabel: contains(q.q) }, { reason: contains(q.q) }];
  const r = await paginate(AuditLog, f, q);
  ok(res, r.items, 'OK', { ...r.meta, modules: await AuditLog.distinct('module') });
}

/** Re-encodes uploads, which strips metadata and anything that is not really an image. */
export async function upload(req: Request, res: Response) {
  if (!req.file) throw badRequest('Choose an image');
  let data: Buffer; let mime = 'image/jpeg';
  try {
    const img = sharp(req.file.buffer, { limitInputPixels: 40_000_000, failOn: 'error' });
    const meta = await img.metadata();
    if (!['jpeg', 'png', 'webp', 'heif', 'avif'].includes(meta.format ?? '')) throw new Error('format');
    const resized = img.rotate().resize(900, 900, { fit: 'inside', withoutEnlargement: true });
    if (meta.hasAlpha) { data = await resized.png({ compressionLevel: 9, palette: true }).toBuffer(); mime = 'image/png'; } else data = await resized.jpeg({ quality: 82 }).toBuffer();
  } catch {
    throw badRequest('Upload a JPG, PNG or WebP image');
  }
  const f = await FileAsset.create({ mime, data, size: data.length, uploadedBy: req.user.id });
  created(res, { id: f._id }, 'Image uploaded');
}
export async function file(req: Request, res: Response) {
  const f = await FileAsset.findById(req.valid.params.id);
  if (!f) throw notFound('File');
  res.set({ 'Content-Type': f.mime, 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" });
  res.send(f.data);
}

export async function notifications(req: Request, res: Response) {
  const f = { user: req.user.id };
  const [items, unread] = await Promise.all([Notification.find(f).sort({ createdAt: -1 }).limit(30).lean(), Notification.countDocuments({ ...f, readAt: null })]);
  ok(res, items, 'OK', { unread });
}
export async function readNotifications(req: Request, res: Response) {
  const f: any = { user: req.user.id, readAt: null };
  if (req.valid.body.id) f._id = req.valid.body.id;
  await Notification.updateMany(f, { readAt: new Date() });
  ok(res, {}, 'Marked as read');
}
export async function subscribe(req: Request, res: Response) {
  const { endpoint, keys } = req.valid.body;
  await PushSubscription.updateOne({ endpoint }, { user: req.user.id, endpoint, keys }, { upsert: true });
  ok(res, {}, 'Push notifications on');
}
export async function unsubscribe(req: Request, res: Response) {
  await PushSubscription.deleteOne({ endpoint: req.valid.body.endpoint, user: req.user.id });
  ok(res, {}, 'Push notifications off');
}
