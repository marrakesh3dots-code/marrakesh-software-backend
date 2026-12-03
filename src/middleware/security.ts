import type { NextFunction, Request, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import multer from 'multer';
import { env } from '../config/env';
import { forbidden } from '../utils/errors';

/**
 * CSRF protection for cookie sessions: state-changing calls need a custom header, which a cross-site form cannot send,
 * and any Origin header must be on the allow-list.
 */
export function csrf(req: Request, _res: Response, next: NextFunction) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  const self = `${req.protocol}://${req.get('host')}`;
  if (origin && origin !== self && !env.origins.includes(origin)) throw forbidden('Request origin not allowed', 'ORIGIN');
  if (req.get('x-requested-with') !== 'marrakesh-erp') throw forbidden('Missing request header', 'CSRF');
  next();
}

const limiter = (windowMs: number, limit: number, message: string, extra: object = {}) =>
  rateLimit({
    windowMs, limit, standardHeaders: 'draft-7', legacyHeaders: false, skip: () => env.isTest && process.env.TEST_RATE_LIMIT !== '1',
    message: { success: false, message, code: 'RATE_LIMITED' }, ...extra,
  });
export const apiLimit = limiter(60_000, 600, 'Too many requests. Please wait a moment.');
export const loginLimit = limiter(15 * 60_000, 20, 'Too many attempts. Try again in 15 minutes.', { skipSuccessfulRequests: true });
export const resetLimit = limiter(60 * 60_000, 8, 'Too many requests. Try again later.');
export const enquiryLimit = limiter(60_000, 30, 'Too many enquiries. Try again shortly.');

export const imageUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } }).single('file');
