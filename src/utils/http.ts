import type { Response } from 'express';

export const ok = (res: Response, data: unknown = {}, message = 'OK', meta: unknown = {}, status = 200) =>
  res.status(status).json({ success: true, message, data, meta });
export const created = (res: Response, data: unknown, message: string) => ok(res, data, message, {}, 201);

export const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const contains = (s: string) => ({ $regex: escapeRegex(s), $options: 'i' });

export type PageQuery = { page: number; limit: number; sort?: string; order?: 'asc' | 'desc' };
type PageOptions = { populate?: any; sort?: Record<string, 1 | -1>; sortable?: string[]; select?: any };

/** Paginated find with an allow-list of sortable fields. */
export async function paginate(model: any, filter: any, q: PageQuery, o: PageOptions = {}) {
  const sort = q.sort && o.sortable?.includes(q.sort) ? { [q.sort]: q.order === 'asc' ? 1 : -1, _id: -1 } : (o.sort ?? { createdAt: -1 });
  let find = model.find(filter).sort(sort).skip((q.page - 1) * q.limit).limit(q.limit);
  if (o.populate) find = find.populate(o.populate);
  if (o.select) find = find.select(o.select);
  const [items, total] = await Promise.all([find.lean(), model.countDocuments(filter)]);
  return { items, meta: { page: q.page, limit: q.limit, total, pages: Math.max(1, Math.ceil(total / q.limit)) } };
}
