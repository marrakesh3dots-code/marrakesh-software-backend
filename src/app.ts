import compression from 'compression';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import fs from 'node:fs';
import path from 'node:path';
import mongoose from 'mongoose';
import { pinoHttp } from 'pino-http';
import { env } from './config/env';
import { logger } from './config/logger';
import { errorHandler, notFoundHandler } from './middleware/error';
import routes from './routes';

export function createApp() {
  const app = express();
  app.set('trust proxy', env.TRUST_PROXY);
  app.disable('x-powered-by');
  app.use(helmet({
    contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], imgSrc: ["'self'", 'data:', 'blob:'], styleSrc: ["'self'", "'unsafe-inline'"], scriptSrc: ["'self'"], connectSrc: ["'self'"], fontSrc: ["'self'", 'data:'], workerSrc: ["'self'"], frameSrc: ["'self'", 'blob:'], objectSrc: ["'none'"], frameAncestors: ["'none'"], upgradeInsecureRequests: env.isProd && env.APP_URL.startsWith('https') ? [] : null } },
    // A frontend on another host (e.g. GitHub Pages) must still be able to show uploaded images such as the logo.
    crossOriginResourcePolicy: { policy: env.COOKIE_SAMESITE === 'none' || env.origins.some((o) => !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o)) ? 'cross-origin' : 'same-site' }, strictTransportSecurity: env.isProd,
  }));
  // Share-link tokens are kept out of request logs.
  app.use(pinoHttp({ logger, autoLogging: { ignore: (req) => req.url === '/healthz' }, serializers: { req: (req) => ({ id: req.id, method: req.method, url: req.url.replace(/(public\/invoices\/)[^/?]+/, '$1[token]').split('?')[0] }) } }));
  app.use(cors({ origin: (o, cb) => cb(null, !o || env.origins.includes(o)), credentials: true, allowedHeaders: ['Content-Type', 'X-Requested-With', 'X-Api-Key', 'Authorization'], maxAge: 600 }));
  app.use(compression());
  app.use(express.json({ limit: '300kb' }));
  app.use(cookieParser());
  app.get('/healthz', (_req, res) => { const up = mongoose.connection.readyState === 1; res.status(up ? 200 : 503).json({ ok: up }); });
  app.use('/api/v1', routes);
  app.use('/api', notFoundHandler);

  // One process can serve the built frontend too, which keeps cookies first-party.
  const dist = path.resolve(process.cwd(), process.cwd().endsWith('backend') ? '../frontend/dist' : 'frontend/dist');
  if (fs.existsSync(path.join(dist, 'index.html'))) {
    app.use(express.static(dist, { index: false, setHeaders: (res, f) => res.setHeader('Cache-Control', /[\\/]assets[\\/]/.test(f) ? 'public, max-age=31536000, immutable' : 'no-cache') }));
    app.get(/^\/(?!api\/)/, (_req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.sendFile(path.join(dist, 'index.html')); });
  }
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
