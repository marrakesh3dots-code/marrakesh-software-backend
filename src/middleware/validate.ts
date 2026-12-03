import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { AppError } from '../utils/errors';

type Schemas = { body?: z.ZodType; query?: z.ZodType; params?: z.ZodType };

/** Parses request parts with zod. Handlers read req.valid; unknown keys are dropped. */
export const validate = (s: Schemas) => (req: Request, _res: Response, next: NextFunction) => {
  const valid: any = { ...req.valid };
  for (const part of ['params', 'query', 'body'] as const) {
    const schema = s[part];
    if (!schema) continue;
    const r = schema.safeParse(req[part] ?? {});
    if (!r.success) {
      const details: Record<string, string[]> = {};
      for (const i of r.error.issues) (details[i.path.join('.') || '_'] ??= []).push(i.message);
      return next(new AppError(422, 'Please check the highlighted fields', 'VALIDATION', details));
    }
    valid[part] = r.data;
  }
  req.valid = valid;
  next();
};
