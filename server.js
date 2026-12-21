import http from 'node:http';
import { Readable } from 'node:stream';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import qrcode from 'qrcode-generator';
import { UserError } from './lib/net.js';
import { geocode, placeName, searchArea, shortLabel, suggestPlaces } from './lib/geocode.js';
import { NOT_OFFICIAL_REGEX, PlaceStore } from './lib/places.js';
import { openStore } from './lib/store.js';
import { findWebsite } from './lib/finder.js';
import { GoogleCheck } from './lib/google.js';
import { Auth } from './lib/auth.js';
import { categoryLabel, suggestWord } from './lib/categories.js';
import { LEAD_STATUSES, toBusiness, toCsv, toExcel } from './lib/format.js';
import { checkWebsite, fetchPreview, parseUrl } from './lib/website.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PAGE_SIZE = 50;
const EXPORT_LIMIT = 50000;
const NOT_OFFICIAL = new RegExp(NOT_OFFICIAL_REGEX, 'i');
const RECHECK_AFTER = 30 * 24 * 60 * 60 * 1000;
const FINDER_VERSION = 3; // Raise when lib/finder.js gets better, so that old "none" answers are tried again.
export const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/login.html': ['login.html', 'text/html; charset=utf-8'],
  '/login.js': ['login.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/leaflet.js': ['../node_modules/leaflet/dist/leaflet.js', 'text/javascript; charset=utf-8'],
  '/leaflet.css': ['../node_modules/leaflet/dist/leaflet.css', 'text/css; charset=utf-8'],
  '/font.woff2': ['../node_modules/@fontsource-variable/public-sans/files/public-sans-latin-wght-normal.woff2', 'font/woff2'],
};
// vercel.json repeats this for the pages that Vercel serves itself.
export const PAGE_POLICY = "default-src 'self'; img-src 'self' data: https://tile.openstreetmap.org; frame-src http: https:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

// About 100 m is exact enough to search around, and avoids storing somebody's precise position.
function readPosition(lat, lon) {
  const [y, x] = [lat, lon].map((value) => (value === '' || value == null ? NaN : Math.round(Number(value) * 1000) / 1000));
  if (!(Math.abs(y) <= 85 && Math.abs(x) <= 180)) throw new UserError('That position is not valid.');
  return { lat: y, lon: x };
}

function readOptions(params) {
  const text = (name, max) => (params.get(name) || '').trim().slice(0, max);
  const query = text('q', 100);
  const location = text('where', 200);
  if (!query) throw new UserError('Enter a business type or name.');
  if (!location) throw new UserError('Enter a location.');
  const at = text('at', 30);
  const radius = Number(params.get('radius') || 0);
  if (!(radius >= 0 && radius <= 30)) throw new UserError('The radius must be between 1 and 30 km.');
  return {
    query,
    location,
    at: at ? readPosition(...at.split(',')) : null,
    radius: radius || null,
    website: ['yes', 'possible', 'unknown', 'no'].includes(params.get('website')) ? params.get('website') : 'any',
    phone: params.get('phone') === '1',
    find: text('find', 100),
    category: text('category', 100),
    sort: text('sort', 20),
    page: Math.min(100000, Math.max(1, Math.floor(Number(params.get('page')) || 1))),
  };
}

async function readJson(req) {
  if (!/^application\/json/.test(req.headers['content-type'] || '')) throw new UserError('Expected JSON.', 415);
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 20000) throw new UserError('Request too large.', 413);
  }
  // Vercel may have read the request already.
  if (!body && req.body) return typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
  try {
    return JSON.parse(body);
  } catch {
    throw new UserError('Invalid JSON.');
  }
}

export function readSettings(env = process.env) {
  return {
    mongoUri: env.MONGODB_URI?.trim(),
    password: env.APP_PASSWORD?.trim(),
    googleKey: env.GOOGLE_PLACES_API_KEY?.trim(),
    googleLimit: Math.max(0, Number(env.GOOGLE_MONTHLY_LIMIT || 1000) || 0),
  };
}

// In pieces, because Vercel limits a response that is sent in one go to 4.5 MB.
function sendBody(res, body) {
  const data = Buffer.from(body);
  const pieces = Array.from({ length: Math.ceil(data.length / 65536) }, (_, i) => data.subarray(i * 65536, (i + 1) * 65536));
  Readable.from(pieces).pipe(res);
}

// online: running on Vercel, where several copies may run at once and nothing on disk lasts.
export async function createApp({ dataDir = path.join(ROOT, 'data'), mongoUri, locate = geocode, nameOf = placeName, find = findWebsite, googleKey, googleLimit, googleRequest, password, online = false, openStorage = openStore } = {}) {
  const store = await openStorage({ dataDir, mongoUri });
  const auth = new Auth({ password, store, secure: online });
  await auth.open();
  const google = new GoogleCheck({ key: googleKey, limit: googleLimit, store, request: googleRequest });
  await google.open();
  const googleAnswers = new Map(); // business id -> website or '', for this session only
  const places = new PlaceStore(dataDir, { shared: online ? store : null });
  await places.open();
  let syncedAt = Date.now();
  // Another copy of the app may have found or saved websites in the meantime.
  async function syncWebsites() {
    if (!online) return;
    const started = Date.now();
    const changed = (await store.websites(new Date(syncedAt - 60000).toISOString())).filter((s) => websites.get(s.id)?.checked !== s.checked);
    syncedAt = started;
    for (const site of changed) websites.set(site.id, site);
    await places.setWebsites(changed);
  }
  const websites = new Map((await store.websites()).map((site) => [site.id, site]));
  await places.setWebsites([...websites.values()]);

  const needsWebsiteCheck = (b) => {
    const site = websites.get(b.id);
    if (b.website || site?.level === 'manual') return false;
    return guessIsDue(b) || (google.enabled && !googleAnswers.has(b.id));
  };
  const guessIsDue = (b) => {
    const site = websites.get(b.id);
    return !b.possibleWebsite && !(site?.finder === FINDER_VERSION && Date.now() - Date.parse(site.checked) < RECHECK_AFTER);
  };

  async function withLeads(rows) {
    const leads = new Map((rows.length > 500 ? await store.leads() : await store.leads(rows.map((r) => r.id))).map((l) => [l.id, l]));
    return rows.map((row) => {
      const business = toBusiness(row, leads.get(row.id));
      return { ...business, checkWebsite: needsWebsiteCheck(business) };
    });
  }

  async function oneBusiness({ id, lat, lon }) {
    if (typeof id !== 'string' || !/^[\w-]{8,64}$/.test(id)) throw new UserError('Unknown business.');
    await syncWebsites();
    const row = await places.byId(id, Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null);
    if (row) return (await withLeads([row]))[0];
    // Its area may have left the cache; a saved lead still carries its details.
    const [lead] = await store.leads([id]);
    if (!lead?.business) throw new UserError('This business is no longer loaded. Run the search again.', 404);
    return applyWebsite({ ...lead.business, lead: { status: lead.status, note: lead.note } });
  }

  // The same rules as withFound() in lib/places.js, for details that come from a saved lead.
  function applyWebsite(business) {
    const site = websites.get(business.id);
    const answer = googleAnswers.get(business.id);
    const result = { ...business };
    const set = (website, websiteSource, possibleWebsite, websiteStatus) => Object.assign(result, { website, websiteSource, possibleWebsite, websiteStatus });
    if (site?.level === 'manual') set(site.url, site.url ? 'manual' : '', '', site.url ? 'yes' : 'no');
    else if (business.website) result.websiteStatus = 'yes';
    else if (site?.level === 'verified') set(site.url, 'verified', '', 'yes');
    else if (answer?.url) set(answer.url, 'google', '', 'yes');
    else {
      const possible = site?.level === 'possible' ? site.url : business.possibleWebsite || '';
      set('', '', possible, possible ? 'possible' : answer ? 'no' : 'unknown');
    }
    return { ...result, checkWebsite: needsWebsiteCheck(result) };
  }

  // Saved details must not contain what came from Google.
  const withoutGoogle = (b) => (b.websiteSource === 'google' || (b.websiteStatus === 'no' && websites.get(b.id)?.level !== 'manual')
    ? { ...b, website: '', websiteSource: '', websiteStatus: 'unknown' } : b);

  async function rememberWebsite(site) {
    await store.saveWebsite(site);
    websites.set(site.id, site);
    await places.setWebsites([site]);
  }

  async function allLeads() {
    await syncWebsites();
    const result = [];
    for (const lead of await store.leads()) {
      const business = lead.business || await oneBusiness(lead).catch(() => null);
      if (business) result.push({ ...applyWebsite({ ...business, id: lead.id }), lead: { status: lead.status, note: lead.note } });
    }
    return result;
  }

  async function findLandmark(name, city) {
    const { box } = searchArea(city, null);
    const { area } = await places.ensureArea(box);
    return places.landmark(name, area, box);
  }

  async function runSearch(options, limit, offset) {
    await syncWebsites();
    const place = options.at ? { label: options.location, ...options.at, box: null } : await locate(options.location, findLandmark);
    const area = searchArea(place, options.radius);
    const { area: cached, downloaded } = await places.ensureArea(area.box);
    const run = (query) => places.search({ ...options, query, area: cached, box: area.box, center: place, radiusKm: area.radiusKm, limit, offset });
    let result = await run(options.query);
    let correctedTo = null;
    if (!result.total) {
      const guess = suggestWord(options.query);
      const retry = guess && await run(guess);
      if (retry?.total) [result, correctedTo] = [retry, guess];
    }
    return { place, area, downloaded, correctedTo, ...result, items: await withLeads(result.items) };
  }

  async function sendExport(res, items, name, format) {
    const excel = format === 'xlsx';
    const body = excel ? await toExcel(items) : toCsv(items);
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'businesses';
    res.writeHead(200, {
      'Content-Type': excel ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${slug}.${excel ? 'xlsx' : 'csv'}"`,
    });
    sendBody(res, body);
  }

  const routes = {
    'POST /api/login': async (req, res) => {
      await auth.signIn(req, res, (await readJson(req)).password);
      return { ok: true };
    },

    'POST /api/logout': async (req, res) => {
      auth.signOut(res);
      return { ok: true };
    },

    'GET /api/home': async () => ({
      statuses: LEAD_STATUSES,
      storage: store.label,
      login: auth.required,
      google: google.status(),
      leads: await store.countLeads(),
      recent: await store.recentSearches(),
      // Where the start map opens before any search has been remembered with its position.
      area: places.index.areas.at(-1)?.box || null,
    }),

    'GET /api/search': async (req, res, params) => {
      const options = readOptions(params);
      const result = await runSearch(options, PAGE_SIZE, (options.page - 1) * PAGE_SIZE);
      const location = shortLabel(result.place.label);
      if (options.page === 1 && result.total && !options.find) {
        const search = { q: options.query, where: options.location, radius: options.radius, position: options.at, center: { lat: result.place.lat, lon: result.place.lon }, total: result.total, at: new Date().toISOString() };
        // A failure to remember the search should not hide its results.
        await store.saveSearch([options.query, options.location, options.radius || '', ...(options.at ? ['here'] : [])].join('|').toLowerCase(), search).catch((e) => console.warn('Could not save the search:', e.message));
      }
      return {
        location,
        center: { lat: result.place.lat, lon: result.place.lon },
        radiusKm: result.area.radiusKm,
        limited: result.area.limited,
        correctedTo: result.correctedTo,
        dataRelease: places.index.release.id,
        total: result.total,
        matching: result.matching,
        withWebsite: result.withWebsite,
        possibleWebsite: result.possibleWebsite,
        unknownWebsite: result.unknownWebsite,
        noWebsite: result.noWebsite,
        withPhone: result.withPhone,
        filtered: result.filtered,
        page: options.page,
        pageSize: PAGE_SIZE,
        pages: Math.max(1, Math.ceil(result.filtered / PAGE_SIZE)),
        categories: result.categories.map((c) => ({ value: c.category, label: categoryLabel(c.category), count: c.count })),
        items: result.items,
      };
    },

    'GET /api/export': async (req, res, params) => {
      const options = readOptions(params);
      const { items } = await runSearch(options, EXPORT_LIMIT, 0);
      await sendExport(res, items, `${options.query}-${options.location}`, params.get('format'));
    },

    'GET /api/leads': async () => allLeads(),

    'GET /api/leads/export': async (req, res, params) => sendExport(res, await allLeads(), 'leads', params.get('format')),

    'POST /api/lead': async (req) => {
      const { id, status, note, lat, lon } = await readJson(req);
      if (!LEAD_STATUSES.includes(status)) throw new UserError('Unknown call status.');
      if (typeof note !== 'string' || note.length > 1000) throw new UserError('Notes can be at most 1,000 characters.');
      const { lead, checkWebsite: _, ...business } = withoutGoogle(await oneBusiness({ id, lat, lon }));
      if (status || note.trim()) await store.saveLead({ id, status, note: note.trim(), updated: new Date().toISOString(), business });
      else await store.deleteLead(id);
      return { leads: await store.countLeads() };
    },

    // Looks for a website the public listing does not have: free guesses first, then Google if connected.
    'POST /api/website/find': async (req) => {
      let business = await oneBusiness(await readJson(req));
      if (!business.checkWebsite) return business;
      if (guessIsDue(business)) {
        const { url, level } = await find(business);
        // You may have entered a website while the search was running.
        if (websites.get(business.id)?.level !== 'manual') {
          await rememberWebsite({ id: business.id, url, level, finder: FINDER_VERSION, checked: new Date().toISOString() });
        }
        business = applyWebsite(business);
      }
      if (!business.website && business.checkWebsite && google.enabled) {
        try {
          const answer = await google.look(business);
          if (answer) {
            const url = /^https?:\/\//i.test(answer.url) && !NOT_OFFICIAL.test(answer.url) ? answer.url : '';
            googleAnswers.set(business.id, { url });
            await places.setGoogle(business.id, url);
          } else {
            googleAnswers.set(business.id, null); // Asked, no clear match: stays unknown.
          }
        } catch (error) {
          console.warn(error.message);
          return { ...applyWebsite(business), checkWebsite: false, google: google.status(), googleFailed: true };
        }
      }
      return { ...applyWebsite(business), google: google.status() };
    },

    // Confirm, correct or remove a website by hand. An empty address means "has no website".
    'POST /api/website/set': async (req) => {
      const { id, url, lat, lon } = await readJson(req);
      const business = await oneBusiness({ id, lat, lon });
      if (typeof url !== 'string' || url.length > 500) throw new UserError('That website address is not valid.');
      const text = url.trim();
      const address = text && parseUrl(/^https?:\/\//i.test(text) ? text : `https://${text}`).href;
      if (address && !new URL(address).hostname.includes('.')) throw new UserError('That website address is not valid.');
      await rememberWebsite({ id, url: address, level: 'manual', checked: new Date().toISOString() });
      return applyWebsite(business);
    },

    // The browser's position, with a readable name. POST keeps it out of logs and history.
    'POST /api/here': async (req) => {
      const { lat, lon } = await readJson(req);
      const position = readPosition(lat, lon);
      const label = await nameOf(position.lat, position.lon).catch((error) => {
        console.warn('Could not name the position:', error.message);
        return '';
      });
      return { label: shortLabel(label) || 'My location', at: `${position.lat},${position.lon}` };
    },

    'GET /api/suggest': async (req, res, params) => {
      const text = (params.get('q') || '').trim().slice(0, 100);
      return text.length < 3 ? [] : suggestPlaces(text).catch(() => []);
    },

    'GET /api/website/check': async (req, res, params) => checkWebsite(params.get('url') || ''),

    'GET /api/website/preview': async (req, res, params) => {
      const scripts = params.get('scripts') !== '0';
      const { type, body } = await fetchPreview(params.get('url') || '', { scripts });
      res.writeHead(200, {
        'Content-Type': type,
        // The copied page runs in its own isolated origin: it cannot reach this app's data or submit forms.
        'Content-Security-Policy': `sandbox ${scripts ? 'allow-scripts ' : ''}allow-popups allow-popups-to-escape-sandbox`,
        'Referrer-Policy': 'no-referrer',
      });
      sendBody(res, body);
    },

    'GET /api/qr': async (req, res, params) => {
      const number = params.get('tel') || '';
      if (!/^\+?\d{3,20}$/.test(number)) throw new UserError('Invalid phone number.');
      const qr = qrcode(0, 'M');
      qr.addData('tel:' + number);
      qr.make();
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      res.end(qr.createSvgTag({ cellSize: 6, margin: 12, scalable: true }));
    },
  };

  async function handle(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    const sendJson = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(value));
    };
    try {
      const url = new URL(req.url, 'http://localhost');
      // Other websites open in the same browser must not be able to use this server.
      const host = (req.headers.host || '').replace(/:\d+$/, '');
      const site = req.headers['sec-fetch-site'];
      const isApi = url.pathname.startsWith('/api/');
      // Online, Vercel only passes on requests for this project's own addresses.
      if ((!online && !['localhost', '127.0.0.1', '[::1]'].includes(host)) || (isApi && site && !['same-origin', 'none'].includes(site))) {
        throw new UserError('Forbidden.', 403);
      }
      if (STATIC[url.pathname] && req.method === 'GET') {
        const [file, type] = STATIC[url.pathname];
        res.writeHead(200, { 'Content-Type': type, 'Content-Security-Policy': PAGE_POLICY });
        res.end(fs.readFileSync(path.join(ROOT, 'public', file)));
        return;
      }
      const name = `${req.method} ${url.pathname}`;
      if (isApi && name !== 'POST /api/login' && !auth.signedIn(req)) throw new UserError('Sign in first.', 401);
      const route = routes[name];
      if (!route) throw new UserError('Not found.', 404);
      const value = await route(req, res, url.searchParams);
      if (value !== undefined) sendJson(200, value);
    } catch (error) {
      if (!(error instanceof UserError)) console.error(error);
      if (res.headersSent) return res.destroy();
      sendJson(error.status || 500, { error: error instanceof UserError ? error.message : 'Something went wrong. Please try again.' });
    }
  }

  const server = http.createServer(handle);
  server.on('close', () => {
    places.close();
    store.close();
  });
  return { server, handle, places, store };
}

function openBrowser(url) {
  const [command, args] = { win32: ['cmd', ['/c', 'start', '', url]], darwin: ['open', [url]] }[process.platform] || ['xdg-open', [url]];
  spawn(command, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.loadEnvFile(path.join(ROOT, '.env'));
  } catch {
    // No .env file: use the defaults.
  }
  const firstPort = Number(process.env.PORT) || 8765;
  let port = firstPort;
  const settings = readSettings();
  const { mongoUri } = settings;
  const { server } = await createApp(settings).catch((error) => {
    console.error(mongoUri && /^Mongo/.test(error.name)
      ? `Could not connect to MongoDB: ${error.message.replaceAll(mongoUri, 'the configured address')}\nCheck MONGODB_URI in the .env file, and that your IP address is allowed if you use Atlas.`
      : error);
    process.exit(1);
  });
  const ready = () => {
    console.log(`Business Finder is running at http://localhost:${port}\nPress Ctrl+C to stop.`);
    if (process.argv.includes('--open')) openBrowser(`http://localhost:${port}`);
  };
  server.on('error', (error) => {
    // Windows blocks some ports without anything running on them; use the next free one.
    if (error.code === 'EACCES' && port < firstPort + 20) {
      port += 1;
      server.listen(port, '127.0.0.1');
      return;
    }
    console.error(error.code === 'EADDRINUSE' ? `Port ${port} is already in use. Business Finder may already be running at http://localhost:${port}` : error);
    process.exit(1);
  });
  server.on('listening', ready);
  server.listen(port, '127.0.0.1');
}
