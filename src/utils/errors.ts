export class AppError extends Error {
  constructor(public status: number, message: string, public code = 'ERROR', public details?: unknown) {
    super(message);
  }
}
export const badRequest = (m: string, code = 'BAD_REQUEST', d?: unknown) => new AppError(400, m, code, d);
export const unauthorized = (m = 'Please sign in to continue') => new AppError(401, m, 'UNAUTHORIZED');
export const forbidden = (m = 'You do not have permission to do this', code = 'FORBIDDEN') => new AppError(403, m, code);
export const notFound = (what = 'Record') => new AppError(404, `${what} not found`, 'NOT_FOUND');
export const conflict = (m: string, code = 'CONFLICT', d?: unknown) => new AppError(409, m, code, d);
/** Field-level error shaped like the ones request validation returns. */
export const fieldError = (field: string, m: string) => new AppError(422, m, 'VALIDATION', { [field]: [m] });
