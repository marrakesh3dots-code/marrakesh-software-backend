import { ensureWindowsRuntime } from '../scripts/win-runtime';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

export default async function setup() {
  ensureWindowsRuntime();
  const rs = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' }, binary: { version: '7.0.24' } });
  process.env.TEST_MONGO = rs.getUri();
  return async () => { await rs.stop(); };
}
