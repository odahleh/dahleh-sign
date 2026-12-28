import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { config } from './config';

export class HttpError extends Error {
  constructor(public status: number, public code: string, message?: string, public extra?: Record<string, unknown>) {
    super(message ?? code);
  }
}

export const bad = (code: string, message?: string) => new HttpError(400, code, message);
export const notFound = () => new HttpError(404, 'not_found');

export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) {
    const issue = r.error.issues[0];
    throw new HttpError(400, 'invalid_input', `${issue.path.join('.') || 'body'}: ${issue.message}`);
  }
  return r.data;
}

export function errorHandler(err: any, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.code, message: err.message, ...err.extra });
    return;
  }
  if (err?.code === 'LIMIT_FILE_SIZE') {
    res.status(413).json({ error: 'file_too_large', message: `File is larger than ${config.maxUploadMb} MB` });
    return;
  }
  if (err?.type === 'entity.too.large') { res.status(413).json({ error: 'too_large' }); return; }
  if (err?.type === 'entity.parse.failed') { res.status(400).json({ error: 'invalid_json' }); return; }
  console.error('[error]', err);
  res.status(500).json({ error: 'server_error' });
}

export function baseUrlOf(req: Request): string {
  return config.baseUrl || `${req.protocol}://${req.get('host')}`;
}

export const clientIp = (req: Request) => (req.ip ?? '').replace(/^::ffff:/, '');
export const userAgent = (req: Request) => String(req.get('user-agent') ?? '').slice(0, 400);

const buckets = new Map<string, { count: number; reset: number }>();
/** Fixed-window in-memory limiter. Throws 429 once `max` is exceeded within the window. */
export function rateLimit(key: string, max: number, windowMs: number): void {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.reset < now) { b = { count: 0, reset: now + windowMs }; buckets.set(key, b); }
  b.count++;
  if (b.count > max) throw new HttpError(429, 'rate_limited', 'Too many attempts. Try again later.');
  if (buckets.size > 20000) for (const [k, v] of buckets) if (v.reset < now) buckets.delete(k);
}
export const resetRateLimits = () => buckets.clear();
