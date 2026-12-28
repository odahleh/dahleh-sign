import { config } from './config';
import { initDb, db } from './db';
import { createApp } from './app';

await initDb();
const app = createApp();
const server = app.listen(config.port, () => {
  console.log(`[dahleh-sign] listening on http://localhost:${config.port}`);
  if (config.production && !config.appSecret) console.warn('[dahleh-sign] APP_SECRET is not set: stored secrets are not encrypted at rest');
  if (config.production && !config.baseUrl) console.warn('[dahleh-sign] BASE_URL is not set: signing links use the request host');
});

function shutdown() {
  server.close(() => { db.close().finally(() => process.exit(0)); });
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
