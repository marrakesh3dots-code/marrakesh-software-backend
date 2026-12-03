import type { ClientSession } from 'mongoose';
import { AuditLog } from '../models';
import type { Actor } from '../types';

const SECRET = /password|token|secret|hash|apikey|idempotency/i;
const NOISE = new Set(['_id', '__v', 'createdAt', 'updatedAt', 'createdBy', 'bookingVersion']);

function clean(v: any, depth = 0): any {
  if (v === null || v === undefined || depth > 4) return v ?? null;
  if (v instanceof Date) return v;
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => clean(x, depth + 1));
  if (typeof v === 'object') {
    if (v._bsontype) return String(v);
    return Object.fromEntries(Object.entries(v).filter(([k]) => !NOISE.has(k) || depth > 0).map(([k, x]) => [k, SECRET.test(k) ? '[hidden]' : clean(x, depth + 1)]));
  }
  return v;
}

/** Keeps only the fields that changed. */
export function diff(before: any, after: any) {
  const a = clean(JSON.parse(JSON.stringify(before ?? {})));
  const b = clean(JSON.parse(JSON.stringify(after ?? {})));
  const o: any = {}; const n: any = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (NOISE.has(k)) continue;
    if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) { o[k] = a[k] ?? null; n[k] = b[k] ?? null; }
  }
  return { old: o, new: n };
}

type Entry = { action: string; module: string; recordId?: unknown; recordLabel?: string; old?: any; new?: any; reason?: string };

export async function audit(actor: Actor | null, e: Entry, session?: ClientSession) {
  await AuditLog.create([{
    user: actor?.id, username: actor ? `${actor.name} (${actor.email})` : 'System', ip: actor?.ip, action: e.action, module: e.module,
    recordId: e.recordId ? String(e.recordId) : undefined, recordLabel: e.recordLabel, old: clean(e.old), new: clean(e.new), reason: e.reason,
  }], { session });
}
