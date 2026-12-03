import type { ClientSession } from 'mongoose';
import { Counter } from '../models';

/** Record codes such as CUS-00012. Runs outside transactions, so a failed save may leave a gap. */
export async function nextCode(key: string, prefix: string, digits = 5) {
  const c = await Counter.findOneAndUpdate({ _id: key }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after' }).lean();
  return `${prefix}-${String(c.seq).padStart(digits, '0')}`;
}

export const ensureCounter = (key: string) => Counter.updateOne({ _id: key }, { $setOnInsert: { seq: 0 } }, { upsert: true });

/** Gapless number: incremented inside the caller's transaction, so a rollback returns it. Call ensureCounter first. */
export async function nextInTxn(key: string, session: ClientSession): Promise<number> {
  const c = await Counter.findOneAndUpdate({ _id: key }, { $inc: { seq: 1 } }, { returnDocument: 'after', session }).lean();
  return c.seq;
}
