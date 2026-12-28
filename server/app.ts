import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { ROOT, config } from './config';
import { db } from './db';
import { loadUser } from './auth';
import { errorHandler } from './http';
import { admin } from './routes/admin';
import { pub } from './routes/public';
import { docs, mcp, v1 } from './routes/agent';
import { oauthEndpoints } from './oauth';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', /^\d+$/.test(config.trustProxy) ? Number(config.trustProxy) : config.trustProxy);

  app.use((req, res, next) => {
    res.set({
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
      'permissions-policy': 'camera=(), microphone=(), geolocation=()',
      'content-security-policy':
        "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; " +
        "script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    });
    if (config.production && req.secure) res.set('strict-transport-security', 'max-age=31536000; includeSubDomains');
    next();
  });

  app.get('/healthz', async (_req, res) => {
    try {
      await db.query('select 1');
      res.json({ ok: true });
    } catch {
      res.status(503).json({ ok: false });
    }
  });

  app.use(oauthEndpoints);
  app.use(docs);
  app.use(mcp);

  const api = express.Router();
  api.use((_req, res, next) => { res.set('cache-control', 'no-store'); next(); });
  api.use(express.json({ limit: '45mb' }));
  api.use(pub);
  api.use(loadUser);
  api.use('/v1', v1);
  api.use(admin);
  api.use((_req, res) => { res.status(404).json({ error: 'not_found' }); });
  app.use('/api', api);

  // Built single-page app. In development Vite serves it and proxies /api here.
  const dist = path.join(ROOT, 'dist', 'client');
  if (fs.existsSync(path.join(dist, 'index.html'))) {
    app.use(express.static(dist, {
      index: false,
      setHeaders(res, file) {
        if (file.includes(`${path.sep}assets${path.sep}`)) res.set('cache-control', 'public, max-age=31536000, immutable');
      },
    }));
    app.get(/^(?!\/(api|mcp|token|register|revoke)(\/|$)).*/, (_req, res) => {
      res.set('cache-control', 'no-cache').sendFile(path.join(dist, 'index.html'));
    });
  }

  app.use(errorHandler);
  return app;
}
