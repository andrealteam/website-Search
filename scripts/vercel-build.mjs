// Runs on Vercel only: puts the map library and the font next to the page, where Vercel serves them as static files.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STATIC } from '../server.js';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
for (const [address, [file]] of Object.entries(STATIC)) {
  if (file.startsWith('../')) fs.copyFileSync(path.join(publicDir, file), path.join(publicDir, address));
}
