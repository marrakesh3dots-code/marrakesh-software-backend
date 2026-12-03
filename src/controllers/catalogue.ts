import type { Request, Response } from 'express';
import { Appointment, Category, Service, Staff, Subcategory, User } from '../models';
import { APPT_BLOCKING } from '../constants/enums';
import { has } from '../middleware/auth';
import { audit, diff } from '../services/audit';
import { effectivePrice } from '../services/pricing';
import { nextCode } from '../services/sequence';
import { staffPerformance } from '../services/performance';
import { badRequest, conflict, notFound } from '../utils/errors';
import { contains, created, ok, paginate } from '../utils/http';
import { istDate, range } from '../utils/dates';

export async function tree(_req: Request, res: Response) {
  const [categories, subs, counts] = await Promise.all([
    Category.find().sort({ order: 1, name: 1 }).lean(), Subcategory.find().sort({ order: 1, name: 1 }).lean(),
    Service.aggregate([{ $group: { _id: '$category', n: { $sum: 1 } } }]),
  ]);
  ok(res, categories.map((c: any) => ({ ...c, services: counts.find((x) => String(x._id) === String(c._id))?.n ?? 0, subcategories: subs.filter((s: any) => String(s.category) === String(c._id)) })));
}

/** Shared create / update / delete for categories and subcategories. */
const simple = (Model: any, label: string, inUse: (id: string) => Promise<boolean>) => ({
  async create(req: Request, res: Response) {
    if (req.valid.body.category && !(await Category.exists({ _id: req.valid.body.category }))) throw notFound('Category');
    const d = await Model.create(req.valid.body);
    await audit(req.user, { action: `${label.toLowerCase()}.created`, module: 'Services', recordId: d._id, recordLabel: d.name, new: req.valid.body });
    created(res, d, `${label} added`);
  },
  async update(req: Request, res: Response) {
    const before = await Model.findById(req.valid.params.id).lean();
    if (!before) throw notFound(label);
    const after = await Model.findByIdAndUpdate(before._id, req.valid.body, { returnDocument: 'after', runValidators: true }).lean();
    await audit(req.user, { action: `${label.toLowerCase()}.updated`, module: 'Services', recordId: before._id, recordLabel: after.name, ...diff(before, after) });
    ok(res, after, `${label} saved`);
  },
  async remove(req: Request, res: Response) {
    const d = await Model.findById(req.valid.params.id).lean();
    if (!d) throw notFound(label);
    if (await inUse(String(d._id))) throw conflict(`${label} is in use. Make it inactive instead.`);
    await Model.deleteOne({ _id: d._id });
    await audit(req.user, { action: `${label.toLowerCase()}.deleted`, module: 'Services', recordId: d._id, recordLabel: d.name, old: d });
    ok(res, {}, `${label} deleted`);
  },
});
export const categories = simple(Category, 'Category', async (id) => !!((await Service.exists({ category: id })) || (await Subcategory.exists({ category: id }))));
export const subcategories = simple(Subcategory, 'Subcategory', async (id) => !!(await Service.exists({ subcategory: id })));

export async function listServices(req: Request, res: Response) {
  const q = req.valid.query;
  const f: any = {};
  for (const k of ['category', 'subcategory']) if (q[k]) f[k] = q[k];
  if (q.active !== undefined) f.active = q.active;
  if (q.q) f.name = contains(q.q);
  const populate = [{ path: 'category', select: 'name order active' }, { path: 'subcategory', select: 'name' }, { path: 'tax', select: 'name' }];
  const dress = (s: any) => ({ ...s, effectivePrice: effectivePrice(s), onPromo: effectivePrice(s) !== null && effectivePrice(s) !== s.price });
  if (q.all) return ok(res, (await Service.find(f).populate(populate).sort({ category: 1, order: 1, name: 1 }).limit(2000).lean()).map(dress));
  const r = await paginate(Service, f, q, { populate, sort: { category: 1, order: 1, name: 1 } as any, sortable: ['name', 'price', 'duration', 'loyaltyPoints'] });
  ok(res, r.items.map(dress), 'OK', r.meta);
}
export async function getService(req: Request, res: Response) {
  const s = await Service.findById(req.valid.params.id).lean();
  if (!s) throw notFound('Service');
  ok(res, { ...s, staff: await Staff.find({ services: s._id }).distinct('_id') });
}
async function checkService(b: any) {
  if (!(await Category.exists({ _id: b.category }))) throw notFound('Category');
  if (b.subcategory && !(await Subcategory.exists({ _id: b.subcategory, category: b.category }))) throw badRequest('That subcategory belongs to another category');
}
async function setEligible(service: unknown, staff?: string[]) {
  if (!staff) return;
  await Staff.updateMany({ services: service, _id: { $nin: staff } }, { $pull: { services: service } });
  await Staff.updateMany({ _id: { $in: staff } }, { $addToSet: { services: service } });
}
export async function createService(req: Request, res: Response) {
  const { staff, ...b } = req.valid.body;
  await checkService(b);
  const s = await Service.create(b);
  await setEligible(s._id, staff);
  await audit(req.user, { action: 'service.created', module: 'Services', recordId: s._id, recordLabel: s.name, new: b });
  created(res, s, 'Service added');
}
export async function updateService(req: Request, res: Response) {
  const { staff, ...b } = req.valid.body;
  const before = await Service.findById(req.valid.params.id).lean();
  if (!before) throw notFound('Service');
  await checkService(b);
  const doc = await Service.findById(before._id);
  doc.set(b);
  await doc.save();
  await setEligible(doc._id, staff);
  await audit(req.user, { action: 'service.updated', module: 'Services', recordId: doc._id, recordLabel: doc.name, ...diff(before, doc.toObject()) });
  ok(res, doc, 'Service saved. Existing invoices are unchanged.');
}

// ---- Staff ----
export async function listStaff(req: Request, res: Response) {
  const q = req.valid.query;
  const f: any = {};
  if (q.status) f.status = q.status;
  if (q.service) f.$or = [{ allServices: true }, { services: q.service }];
  if (q.q) f.$and = [{ $or: [{ name: contains(q.q) }, { code: contains(q.q) }, { designation: contains(q.q) }] }];
  const r = await paginate(Staff, f, q, { sort: { name: 1 }, sortable: ['name', 'joiningDate'], populate: { path: 'user', select: 'name email' } });
  ok(res, r.items, 'OK', r.meta);
}
/** Minimal list for pickers and the calendar. */
export async function staffOptions(_req: Request, res: Response) {
  ok(res, await Staff.find({ status: 'Active' }).sort({ name: 1 }).select('name designation color allServices services workingHours leaves image').lean());
}
export async function getStaff(req: Request, res: Response) {
  const s = await Staff.findById(req.valid.params.id).populate('services', 'name').populate('user', 'name email').lean();
  if (!s) throw notFound('Staff member');
  ok(res, s);
}
async function checkUser(user?: string | null) {
  if (user && !(await User.exists({ _id: user }))) throw notFound('Login account');
}
export async function createStaff(req: Request, res: Response) {
  await checkUser(req.valid.body.user);
  const s = await Staff.create({ ...req.valid.body, code: await nextCode('staff', 'EMP', 3) });
  await audit(req.user, { action: 'staff.created', module: 'Staff', recordId: s._id, recordLabel: `${s.code} ${s.name}`, new: req.valid.body });
  created(res, s, 'Staff member added');
}
export async function updateStaff(req: Request, res: Response) {
  const before = await Staff.findById(req.valid.params.id).lean();
  if (!before) throw notFound('Staff member');
  await checkUser(req.valid.body.user);
  const b = req.valid.body;
  const after = await Staff.findByIdAndUpdate(before._id, b, { returnDocument: 'after', runValidators: true }).lean();
  await audit(req.user, { action: 'staff.updated', module: 'Staff', recordId: before._id, recordLabel: `${after.code} ${after.name}`, ...diff(before, after) });
  const upcoming = after.status !== 'Active' ? await Appointment.countDocuments({ 'services.staff': after._id, status: { $in: APPT_BLOCKING }, date: { $gte: istDate() } }) : 0;
  ok(res, after, upcoming ? `Saved. ${upcoming} upcoming appointment${upcoming > 1 ? 's' : ''} still need another staff member.` : 'Staff member saved');
}
export async function performance(req: Request, res: Response) {
  const r = range(req.valid.query.from ?? istDate().slice(0, 8) + '01', req.valid.query.to);
  const rows = await staffPerformance(r, req.valid.params.id);
  const row = rows[0] ?? null;
  if (row && !has(req.user, 'invoices.view')) { delete (row as any).revenue; delete (row as any).averageValue; }
  ok(res, row);
}
