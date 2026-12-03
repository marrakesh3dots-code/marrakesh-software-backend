import mongoose from 'mongoose';
import { createApp } from './app';
import { connectDb } from './config/db';
import { env } from './config/env';
import { logger } from './config/logger';
import { startJobs } from './jobs';
import { bootstrap } from './services/bootstrap';

try {
  await connectDb();
  await bootstrap();
} catch (err) {
  logger.fatal({ err }, 'Startup failed');
  process.exit(1);
}
const server = createApp().listen(env.PORT, () => logger.info(`ERP API listening on port ${env.PORT}`));
const stopJobs = env.ENABLE_JOBS ? startJobs() : () => {};

async function shutdown() {
  stopJobs();
  server.close();
  await mongoose.disconnect();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
