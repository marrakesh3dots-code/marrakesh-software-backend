import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { env } from '../config/env';
import { logger } from '../config/logger';
import { AppError } from '../utils/errors';

const DUP: Record<string, string> = {
  phone: 'A record with this mobile number already exists', email: 'This email is already in use', name: 'This name is already in use',
  appointment: 'A visit already exists for this appointment', activeVisit: 'This visit has already been billed', user: 'This login is already linked to another staff member',
  idempotencyKey: 'This request was already processed',
};

export function notFoundHandler(req: Request, res: Response) {
  res.status(404).json({ success: false, message: `No route for ${req.method} ${req.path}`, code: 'NOT_FOUND' });
}

export function errorHandler(err: any, req: Request, res: Response, _next: NextFunction) {
  const send = (status: number, message: string, code: string, details?: unknown) => res.status(status).json({ success: false, message, code, details });
  if (err instanceof AppError) return send(err.status, err.message, err.code, err.details);
  if (err?.code === 11000) {
    const key = Object.keys(err.keyPattern ?? {}).pop() ?? '';
    return send(409, DUP[key] ?? 'This record already exists', 'DUPLICATE', key ? { [key]: [DUP[key] ?? 'Already exists'] } : undefined);
  }
  if (err?.name === 'ValidationError') return send(422, 'Please check the highlighted fields', 'VALIDATION', Object.fromEntries(Object.entries<any>(err.errors).map(([k, v]) => [k, [v.message]])));
  if (err?.name === 'CastError') return send(400, 'Invalid reference', 'BAD_REQUEST');
  if (err instanceof multer.MulterError) return send(400, err.code === 'LIMIT_FILE_SIZE' ? 'Images must be 5 MB or smaller' : 'Upload failed', 'UPLOAD');
  if (err?.type === 'entity.parse.failed') return send(400, 'Request body is not valid JSON', 'BAD_REQUEST');
  if (err?.type === 'entity.too.large') return send(413, 'Request is too large', 'TOO_LARGE');
  logger.error({ err, path: req.path }, 'Unhandled error');
  if (env.isTest) console.error(err);
  send(500, 'Something went wrong. Please try again.', 'INTERNAL');
}
