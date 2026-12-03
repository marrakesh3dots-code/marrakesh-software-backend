import mongoose, { type ClientSession } from 'mongoose';
import { env } from './env';
import { logger } from './logger';

mongoose.set('strictQuery', true);

/** Connects and verifies that the deployment supports multi-document transactions. */
export async function connectDb(uri = env.MONGODB_URI) {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10_000, autoIndex: false, autoCreate: false });
  const hello = await mongoose.connection.db!.admin().command({ hello: 1 });
  if (!hello.setName && hello.msg !== 'isdbgrid') {
    // Billing, bookings and loyalty depend on transactions, so a standalone server is refused outright.
    throw new Error('MongoDB must be a replica set or sharded cluster (MongoDB Atlas qualifies). Standalone servers do not support transactions.');
  }
  logger.info({ db: mongoose.connection.name }, 'MongoDB connected');
}

/** Creates missing collections and indexes. Never drops an index an operator added by hand. */
export async function syncIndexes() {
  for (const m of Object.values(mongoose.models)) {
    await m.createCollection();
    await m.createIndexes();
  }
}

/** Runs fn in a transaction. Transient write conflicts are retried by the driver, so fn must be repeatable. */
export async function withTxn<T>(fn: (s: ClientSession) => Promise<T>): Promise<T> {
  const session = await mongoose.startSession();
  try {
    return (await session.withTransaction(() => fn(session), { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } })) as T;
  } finally {
    await session.endSession();
  }
}
