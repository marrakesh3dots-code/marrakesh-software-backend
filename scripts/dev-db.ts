// Development database: a private single-node replica set (transactions need one), kept in .data/. Not for production.
import fs from 'node:fs';
import path from 'node:path';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { ensureWindowsRuntime } from './win-runtime';

const dbPath = path.resolve(import.meta.dirname, '../../.data/mongo');
fs.mkdirSync(dbPath, { recursive: true });
ensureWindowsRuntime();
const rs = await MongoMemoryReplSet.create({ binary: { version: '7.0.24' }, replSet: { name: 'rs0', storageEngine: 'wiredTiger' }, instanceOpts: [{ port: 27027, dbPath, storageEngine: 'wiredTiger' }] });
console.log(`Development MongoDB ready on port 27027. Data folder: ${dbPath}`);
const stop = async () => { await rs.stop({ doCleanup: false }); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => {}, 60_000);
