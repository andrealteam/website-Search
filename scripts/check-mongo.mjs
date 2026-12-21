// npm run check-mongo: tries everything the app does with MongoDB, using MONGODB_URI from .env.
// It works in a separate database, business_finder_check, and removes it afterwards.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSettings } from '../server.js';
import { openStore } from '../lib/store.js';
import { checkStore } from '../test/store-check.js';

try {
  process.loadEnvFile(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.env'));
} catch {
  // Use the environment as it is.
}
const { mongoUri } = readSettings();
if (!mongoUri) {
  console.error('MONGODB_URI is empty. Put your connection string in the .env file first.');
  process.exit(1);
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'business-finder-check-'));
let store;
try {
  store = await openStore({ dataDir: dir, mongoUri, database: 'business_finder_check' });
  await checkStore(store, dir);
  console.log('MongoDB works: leads, websites, searches, sign-in limits and shared areas were saved and read back.');
} catch (error) {
  console.error('MongoDB check failed:', error.message.replaceAll(mongoUri, '(MONGODB_URI)'));
  process.exitCode = 1;
} finally {
  await store?.db.dropDatabase().catch(() => {});
  await store?.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
