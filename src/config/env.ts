import 'dotenv/config';
import { z } from 'zod';

const blank = (v: unknown) => (v === '' ? undefined : v);
const opt = z.preprocess(blank, z.string().optional());

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(5000),
  MONGODB_URI: z.string().default('mongodb://127.0.0.1:27027/marrakesh_erp?replicaSet=rs0'),
  JWT_SECRET: z.preprocess(blank, z.string().min(32).optional()),
  SESSION_HOURS: z.coerce.number().min(1).max(168).default(12),
  CLIENT_ORIGINS: z.string().default('http://localhost:5180'),
  APP_URL: z.string().default('http://localhost:5180'),
  COOKIE_SAMESITE: z.enum(['lax', 'strict', 'none']).default('lax'),
  TRUST_PROXY: z.coerce.number().default(0),
  BCRYPT_ROUNDS: z.coerce.number().min(4).max(15).default(12),
  INITIAL_ADMIN_EMAIL: opt,
  INITIAL_ADMIN_PASSWORD: opt,
  ENQUIRY_API_KEY: z.preprocess(blank, z.string().min(24).optional()),
  SMTP_HOST: opt,
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_USER: opt,
  SMTP_PASS: opt,
  MAIL_FROM: opt,
  VAPID_PUBLIC_KEY: opt,
  VAPID_PRIVATE_KEY: opt,
  VAPID_SUBJECT: z.string().default('mailto:admin@example.com'),
  ENABLE_JOBS: z.preprocess((v) => v === undefined || v === '' || v === 'true', z.boolean()),
  LOG_LEVEL: z.string().default('info'),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:', z.flattenError(parsed.error).fieldErrors);
  process.exit(1);
}
const e = parsed.data;
const isProd = e.NODE_ENV === 'production';
if (isProd && !e.JWT_SECRET) {
  console.error('JWT_SECRET (32+ characters) is required in production.');
  process.exit(1);
}

export const env = {
  ...e,
  isProd,
  isTest: e.NODE_ENV === 'test',
  // Development-only fallback; production exits above when no secret is set.
  JWT_SECRET: e.JWT_SECRET ?? 'development-only-secret-not-used-in-production',
  // Only scheme + host + port count, so "https://x.github.io/app/" still matches the browser's Origin "https://x.github.io".
  origins: e.CLIENT_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean).map((s) => { try { return new URL(s).origin; } catch { return s.replace(/\/+$/, ''); } }),
};
