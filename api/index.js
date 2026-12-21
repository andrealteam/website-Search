// Entry point on Vercel; vercel.json sends every /api/ request here. On your own computer server.js is used instead.
import os from 'node:os';
import path from 'node:path';
import { createApp, readSettings } from '../server.js';
import { MIN_PASSWORD } from '../lib/auth.js';

let app;

// What is still missing in the project's environment variables, or null.
export function setupProblem({ mongoUri, password }) {
  if (!mongoUri) return 'Setup is not finished: add MONGODB_URI to the environment variables in Vercel, then redeploy.';
  if (!password || password.length < MIN_PASSWORD) return `Setup is not finished: add APP_PASSWORD (at least ${MIN_PASSWORD} characters) to the environment variables in Vercel, then redeploy.`;
  return null;
}

function refuse(res, message) {
  res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ error: message }));
}

export default async function handler(req, res) {
  // In case the rewritten address arrives instead of the original one.
  const url = new URL(req.url, 'http://localhost');
  const route = url.searchParams.get('__route');
  url.searchParams.delete('__route');
  if (route && /^\/api(\/index)?$/.test(url.pathname)) url.pathname = `/api/${route}`;
  req.url = url.pathname + url.search;

  const settings = readSettings();
  const problem = setupProblem(settings);
  if (problem) return refuse(res, problem);
  try {
    app ??= createApp({ ...settings, online: true, dataDir: path.join(os.tmpdir(), 'business-finder') });
    const { handle } = await app;
    return await handle(req, res);
  } catch (error) {
    app = undefined; // Try again with the next request.
    // The message can contain the server address, so it only goes to the log.
    console.error('Could not start:', error.name, error.message.replaceAll(settings.mongoUri, '(MONGODB_URI)'));
    return refuse(res, 'The app could not start. Check MONGODB_URI, and that MongoDB Atlas allows access from anywhere (0.0.0.0/0). Details are in the Vercel logs.');
  }
}
