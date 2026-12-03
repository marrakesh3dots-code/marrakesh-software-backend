import mongoose from 'mongoose';
import { connectDb } from './config/db';
import { bootstrap } from './services/bootstrap';

await connectDb();
await bootstrap();
await mongoose.disconnect();
console.log('Seed complete.');
