// Runs the real server against a small made-up data set. No internet connection needed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createApp, PAGE_POLICY } from '../server.js';
import { postcodeIn, joinedSpellings, matchesEveryWord, searchArea, shortLabel } from '../lib/geocode.js';
import { singular, suggestWord } from '../lib/categories.js';
import { confidenceLabel, formatPhone, toBusiness, toCsv } from '../lib/format.js';
import { NOT_OFFICIAL_REGEX, PlaceStore } from '../lib/places.js';
import { candidates, findWebsite, judge } from '../lib/finder.js';
import { openStore } from '../lib/store.js';
import { pickMatch } from '../lib/google.js';
import { checkStore } from './store-check.js';
import { setupProblem } from '../api/index.js';
import { canEmbed, checkWebsite, isPublicAddress, parseUrl, prepareHtml } from '../lib/website.js';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'business-finder-test-'));
const box = { south: 12.9, north: 13.1, west: 77.5, east: 77.7 };
const place = { label: 'Testville', lat: 13, lon: 77.6, box };
let app;
let finderResult;
let googleReply;
let base;

const BUSINESSES = [
  // id, name, category, hierarchy, phones, websites, confidence, status, lat, lon
  ['gym-0001', 'Iron House', 'gym', ['sports_and_recreation', 'gym'], ['+919900067511'], ['https://ironhouse.example/'], 0.9, 'open', 13.0, 77.6],
  ['gym-0002', "Gold's Gym", 'gym', ['sports_and_recreation', 'gym'], ['+919900067512'], ['https://www.facebook.com/goldsgym'], 0.8, null, 13.01, 77.6],
  ['gym-0003', 'Closed Gym', 'gym', ['sports_and_recreation', 'gym'], [], [], 0.9, 'permanently_closed', 13.0, 77.6],
  ['gym-0004', 'Far Gym', 'gym', ['sports_and_recreation', 'gym'], [], [], 0.7, null, 13.09, 77.69],
  ['gym-0005', 'iron house', 'gym', ['sports_and_recreation', 'gym'], [], [], 0.95, null, 13.0, 77.6],
  ['food-001', 'Café Olé', 'cafe', ['food_and_drink', 'casual_eatery', 'cafe'], [], ['http://ole.example'], 0.6, null, 13.0, 77.61],
  ['food-002', 'Roma', 'italian_restaurant', ['food_and_drink', 'restaurant', 'italian_restaurant'], ['+912225563664'], [], 0.6, null, 13.0, 77.62],
  ['food-003', "O'Brien's Bar", 'bar', ['food_and_drink', 'alcoholic_beverage_venue', 'bar'], [], [], 0.6, null, 13.0, 77.63],
  ['hair-001', 'Sharp Cuts', 'barber', ['lifestyle_services', 'barber'], [], [], 0.6, null, 13.0, 77.64],
  ['link-001', 'Zen Clinic', 'clinic', ['health_care', 'clinic'], ['+912211112222'], ['https://zen.example/'], 0.9, null, 13.02, 77.6],
  ['link-002', 'Zen Clinic Testville', 'clinic', ['health_care', 'clinic'], ['+912211112222'], [], 0.9, null, 13.03, 77.6],
  ['link-003', 'Other Firm', 'clinic', ['health_care', 'clinic'], ['+912211112222'], [], 0.9, null, 13.04, 77.6],
  ['lang-001', 'जिम घर', null, null, [], [], 0.3, null, 13.0, 77.65],
];

before(async () => {
  app = await createApp({ dataDir, locate: async () => place, nameOf: async (lat) => { if (lat < 0) throw new Error('down'); return 'Astra Tower, New Town, 700161, India'; }, find: async (b) => finderResult(b), googleKey: 'test', googleLimit: 3, googleRequest: async (...a) => googleReply(...a) });
  const { places } = app;
  const text = (v) => (v == null ? 'NULL' : `'${v.replace(/'/g, "''")}'`);
  const texts = (v) => (v ? `[${v.map(text).join(',')}]::VARCHAR[]` : 'NULL::VARCHAR[]');
  await places.local.run(`CREATE TABLE fixture AS ${BUSINESSES.map(([id, name, category, hierarchy, phones, websites, confidence, status, lat, lon]) => `
    SELECT ${text(id)} AS id, {'primary': ${text(name)}} AS names, {'names': {'primary': NULL::VARCHAR}} AS brand,
      {'primary': ${text(category)}::VARCHAR, 'hierarchy': ${texts(hierarchy)}} AS taxonomy, ${text(category)}::VARCHAR AS basic_category,
      ${texts(phones)} AS phones, ${texts(websites)} AS websites, NULL::VARCHAR[] AS socials, NULL::VARCHAR[] AS emails,
      [{'freeform': '1 Main Road', 'locality': 'Testville', 'region': 'IN-KA', 'postcode': '560001', 'country': 'IN'}] AS addresses,
      ${confidence}::DOUBLE AS confidence, ${text(status)}::VARCHAR AS operating_status,
      {'xmin': ${lon}::DOUBLE, 'ymin': ${lat}::DOUBLE} AS bbox`).join(' UNION ALL ')}`);
  places.index.release = { id: 'test', files: [], checked: Date.now() };
  places.index.areas.push(await places.buildArea(places.local, 'fixture', box, 'test'));
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${app.server.address().port}`;
});

after(async () => {
  app.server.closeAllConnections();
  await new Promise((resolve) => app.server.close(resolve));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const post = (pathname, body) => fetch(base + pathname, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const get = (pathname, params = {}) => fetch(`${base}${pathname}?${new URLSearchParams(params)}`);
async function find(q, params = {}) {
  const response = await get('/api/search', { q, where: 'Testville', ...params });
  const body = await response.json();
  return { ...body, httpStatus: response.status, ids: body.items?.map((b) => b.id).sort() };
}

test('finds a category, skips closed businesses and merges duplicates', async () => {
  const result = await find('Gyms');
  assert.deepEqual(result.ids, ['gym-0001', 'gym-0002', 'gym-0004']);
  assert.equal(result.total, 3);
});

test('finds by business name, ignoring case, accents and apostrophes', async () => {
  assert.deepEqual((await find('cafe ole')).ids, ['food-001']);
  assert.deepEqual((await find('OBriens')).ids, ['food-003']);
  assert.deepEqual((await find("o'brien's")).ids, ['food-003']);
  assert.deepEqual((await find('जिम')).ids, ['lang-001']);
});

test('keeps similar words apart', async () => {
  assert.deepEqual((await find('bar')).ids, ['food-003']);
  assert.deepEqual((await find('restaurant')).ids, ['food-002']);
  assert.deepEqual((await find('italian restaurant')).ids, ['food-002']);
});

test('website filter: a Facebook page is not an official website', async () => {
  assert.deepEqual((await find('gym', { website: 'yes' })).ids, ['gym-0001']);
  assert.equal((await find('gym', { website: 'no' })).filtered, 0); // not listed is not proof
  const without = await find('gym', { website: 'unknown' });
  assert.deepEqual(without.ids, ['gym-0002', 'gym-0004']);
  assert.equal(without.total, 3);
  assert.equal(without.filtered, 2);
  assert.deepEqual(without.items.find((b) => b.id === 'gym-0002').profiles, ['https://www.facebook.com/goldsgym']);
});

test('phone filter, radius and sorting', async () => {
  assert.deepEqual((await find('gym', { phone: '1' })).ids, ['gym-0001', 'gym-0002']);
  assert.deepEqual((await find('gym', { radius: '5' })).ids, ['gym-0001', 'gym-0002']);
  const byDistance = await find('gym', { sort: 'distance' });
  assert.deepEqual(byDistance.items.map((b) => b.id), ['gym-0001', 'gym-0002', 'gym-0004']);
  assert.ok(Math.abs(byDistance.items[1].distance - 1.11) < 0.02);
});

test('corrects spelling when nothing matches', async () => {
  const result = await find('restarant');
  assert.equal(result.correctedTo, 'restaurant');
  assert.deepEqual(result.ids, ['food-002']);
});

test('hostile or empty input is handled', async () => {
  assert.equal((await find("'; DROP TABLE fixture; --")).httpStatus, 200);
  assert.equal((await find('gym', { category: "x' OR '1'='1" })).filtered, 0);
  assert.equal((await find('!!!')).httpStatus, 400);
  assert.equal((await find('')).httpStatus, 400);
  assert.equal((await find('gym', { radius: '999' })).httpStatus, 400);
});

test('call status is saved and included in exports', async () => {
  const save = (body) => post('/api/lead', body);
  assert.equal((await save({ id: 'gym-0001', status: 'Interested', note: 'Call, "Monday"' })).status, 200);
  assert.equal((await save({ id: 'gym-0001', status: 'Nonsense', note: '' })).status, 400);
  const csv = await (await get('/api/export', { q: 'gym', where: 'Testville', website: 'yes', format: 'csv' })).arrayBuffer();
  const lines = Buffer.from(csv).toString('utf8').trimEnd().split('\r\n');
  assert.equal(lines.length, 2);
  assert.ok(lines[0].startsWith('\uFEFFName,Category,Phone'));
  assert.match(lines[1], /^Iron House,Gym,\+91 99000 67511,/);
  assert.match(lines[1], /Interested,"Call, ""Monday"""/);
  const leads = await (await get('/api/leads')).json();
  assert.deepEqual(leads.map((l) => [l.name, l.lead.status, l.phones.length]), [['Iron House', 'Interested', 1]]);
  assert.equal((await (await get('/api/home')).json()).leads, 1);
  assert.deepEqual(await (await save({ id: 'gym-0001', status: '', note: '' })).json(), { leads: 0 });
  assert.equal((await save({ id: 'missing-1', status: 'Called', note: '' })).status, 404);
});

test('exports a real Excel file', async () => {
  const response = await get('/api/export', { q: 'gym', where: 'Testville', format: 'xlsx' });
  assert.match(response.headers.get('content-disposition'), /gym-testville\.xlsx/);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(bytes.subarray(0, 2).toString(), 'PK');
});

test('CSV cells cannot run as formulas', () => {
  const row = { id: 'x', name: '=HYPERLINK("http://bad")', phones: [], profiles: [], emails: [], lat: 1, lon: 1, distance: 0 };
  assert.match(toCsv([toBusiness(row)]), /\r\n"'=HYPERLINK/);
});

test('other websites and host names cannot use the server', async () => {
  const status = (headers) => new Promise((resolve, reject) => {
    http.get(`${base}/api/home`, { headers }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  assert.equal(await status({}), 200);
  assert.equal(await status({ Host: 'evil.example' }), 403);
  assert.equal(await status({ 'Sec-Fetch-Site': 'cross-site' }), 403);
  assert.equal((await get('/../package.json')).status, 404);
});

test('website viewer refuses private addresses', async () => {
  for (const address of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:127.0.0.1', '64:ff9b::7f00:1']) {
    assert.equal(isPublicAddress(address), false, address);
  }
  assert.equal(isPublicAddress('93.184.216.34'), true);
  assert.equal(isPublicAddress('2606:4700::1111'), true);
  for (const url of ['file:///c:/x', 'http://127.0.0.1/', 'http://2130706433/', 'http://[::1]/', 'http://u:p@example.com/', 'http://example.com:22/', 'nope']) {
    assert.throws(() => parseUrl(url), url);
  }
  assert.equal((await checkWebsite('http://localhost/')).state, 'down');
  assert.equal((await get('/api/website/preview', { url: base })).status, 400);
});

test('detects sites that refuse embedding', () => {
  assert.equal(canEmbed({}), true);
  assert.equal(canEmbed({ 'x-frame-options': 'SAMEORIGIN' }), false);
  assert.equal(canEmbed({ 'content-security-policy': "default-src *; frame-ancestors 'self'" }), false);
  assert.equal(canEmbed({ 'content-security-policy': 'frame-ancestors *' }), true);
  assert.equal(canEmbed({ 'content-security-policy': "script-src 'self'" }), true);
});

test('preview copy resolves links against the original site and keeps its bytes', () => {
  const html = prepareHtml(Buffer.from('<html><head lang="x"><title>é</title></head></html>'), 'https://a.example/?x=1&y="2');
  assert.equal(html.toString('utf8'), '<html><head lang="x"><base href="https://a.example/?x=1&amp;y=&quot;2"><title>é</title></head></html>');
});

test('QR codes are only made for phone numbers', async () => {
  const response = await get('/api/qr', { tel: '+919900067511' });
  assert.match(await response.text(), /^<svg/);
  assert.equal((await get('/api/qr', { tel: 'javascript:1' })).status, 400);
});

test('search area: whole place, limits and errors', () => {
  assert.equal(searchArea(place, null).box, box);
  assert.equal(searchArea(place, 5).radiusKm, 5);
  assert.equal(searchArea({ ...place, box: null }, null).radiusKm, 3);
  assert.equal(searchArea({ ...place, box: { south: 12.5, north: 13.5, west: 77, east: 78 } }, null).limited, true);
  assert.throws(() => searchArea({ ...place, box: { south: 8, north: 35, west: 68, east: 97 } }, null), /too large/);
});

test('small helpers', () => {
  assert.deepEqual(['gyms', 'bakeries', 'churches', 'business', 'gas', 'spa'].map(singular), ['gym', 'bakery', 'church', 'business', 'gas', 'spa']);
  assert.equal(suggestWord('resturant'), 'restaurant');
  assert.equal(suggestWord('zzzzzzzz'), null);
  assert.deepEqual(formatPhone('080 2526 1735', 'IN'), { text: '+91 80 2526 1735', dial: '+918025261735' });
  assert.equal(formatPhone('n/a', 'IN'), null);
  assert.equal(confidenceLabel(0.9), 'High');
  const social = new RegExp(NOT_OFFICIAL_REGEX, 'i');
  assert.ok(social.test('https://m.facebook.com/x') && social.test('https://wa.me/123') && social.test('https://www.google.co.in/maps'));
  assert.ok(!social.test('https://facebooking.com') && !social.test('https://myfacebook.example/') && !social.test('https://max.com/'));
});

test('found websites change the filters; a possible one counts only after it is confirmed', async () => {
  const roma = async (params) => (await find('Roma', params)).total && (await find('Roma', params)).filtered;
  assert.equal(await roma({ website: 'unknown' }), 1);
  googleReply = () => Response.json({});
  finderResult = () => ({ url: 'https://roma.example/', level: 'possible' });
  const found = await (await post('/api/website/find', { id: 'food-002' })).json();
  assert.deepEqual([found.website, found.possibleWebsite], ['', 'https://roma.example/']);
  assert.deepEqual([await roma({ website: 'no' }), await roma({ website: 'yes' }), await roma({ website: 'possible' })], [0, 0, 1]);
  assert.equal((await (await post('/api/website/set', { id: 'food-002', url: 'roma.example' })).json()).website, 'https://roma.example/');
  assert.deepEqual([await roma({ website: 'yes' }), await roma({ website: 'possible' })], [1, 0]);
  // "No website" entered by hand overrides everything, and is not searched again.
  finderResult = () => assert.fail('must not search again');
  assert.equal((await (await post('/api/website/set', { id: 'food-002', url: '' })).json()).website, '');
  await post('/api/website/find', { id: 'food-002' });
  assert.equal(await roma({ website: 'no' }), 1);
  assert.equal((await post('/api/website/set', { id: 'food-002', url: 'javascript:alert(1)' })).status, 400);
  assert.equal((await post('/api/website/set', { id: 'food-002', url: 'http://127.0.0.1/' })).status, 400);
});

const trainAndGain = {
  name: 'Train And Gain', category: 'Gym', country: 'IN', city: 'Kolkata', postcode: '700161',
  phones: [{ dial: '+919147016485' }], emails: ['info.trainandgain@gmail.com'],
  profiles: ['https://www.facebook.com/1130090293517248', 'https://www.youtube.com/@TrainAndGainGym'],
};

test('website finder builds addresses from social names, email and name', () => {
  const hosts = candidates(trainAndGain);
  assert.deepEqual(hosts[0], { host: 'trainandgaingym.com', own: true });
  assert.ok(hosts.some((h) => h.host === 'trainandgain.in' && !h.own));
  assert.ok(!hosts.some((h) => /gmail|1130090293517248/.test(h.host)));
  assert.equal(candidates({ ...trainAndGain, emails: ['hi@mygym.in'] })[0].host, 'mygym.in');
});

test('website finder accepts only pages with proof', async () => {
  const pad = '<p>Welcome to our place, we are happy to see you here.</p>';
  assert.equal(judge(pad + '<a href="tel:+91 91470-16485">Call</a>', trainAndGain, false), 'verified');
  assert.equal(judge(pad + '00091470164859', trainAndGain, false), null);
  assert.equal(judge(pad + 'Train &amp; Gain, 700161', trainAndGain, false), 'verified');
  assert.equal(judge(pad + 'Train and Gain, Kolkata', trainAndGain, false), 'possible');
  assert.equal(judge(pad + 'Train and Gain, Texas', trainAndGain, false), null);
  assert.equal(judge(pad, trainAndGain, true), 'possible');
  assert.equal(judge('This domain is for sale! Buy this domain today.', trainAndGain, true), null);
  const run = (pages) => findWebsite(trainAndGain, {
    exists: async (host) => Object.keys(pages).some((u) => u.includes(host)),
    load: async (url) => { if (!pages[url]) throw new Error('404'); return { url, html: pages[url] }; },
  });
  assert.deepEqual(await run({}), { url: '', level: 'none' });
  assert.equal((await run({ 'https://trainandgaingym.com/': pad })).level, 'possible');
  // Proof on the contact page is enough, and proof beats a better-looking address.
  assert.equal((await run({ 'https://trainandgaingym.com/': pad + '<a href="/contact">Contact</a>', 'https://trainandgaingym.com/contact': pad + '9147016485' })).level, 'verified');
  assert.deepEqual(await run({ 'https://trainandgaingym.com/': pad, 'https://trainandgain.in/': pad + '9147016485' }), { url: 'https://trainandgain.in/', level: 'verified' });
});

test('locations: a different place is never substituted', () => {
  assert.equal(matchesEveryWord('eco space kolkata', 'Eco Park, Action Area II, Kolkata, India'), false);
  assert.equal(matchesEveryWord('eco space kolkata', 'Ecospace Business Park, Kolkata'), true);
  assert.deepEqual(joinedSpellings('eco space kolkata'), ['ecospace kolkata', 'eco spacekolkata']);
  assert.equal(shortLabel('Indiranagar, Jogpalya, Bengaluru Central City Corporation, Bengaluru, Bengaluru Urban, Karnataka, 560008, India'), 'Indiranagar, Jogpalya, Bengaluru, India');
});

test('a building can be used as a location', async () => {
  const { places } = app;
  const [area] = places.index.areas;
  assert.equal((await places.landmark('iron  house', area, box)).label, 'Iron House, Testville');
  assert.equal(await places.landmark('no such tower', area, box), null);
});

test('storage in files keeps everything, also after a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'business-finder-store-'));
  await checkStore(await openStore({ dataDir: dir }), dir);
  const again = await openStore({ dataDir: dir });
  assert.deepEqual((await again.leads()).map((l) => l.id), ['b']);
  assert.equal(await again.usage('2026-01'), 2);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('borrows a website from another listing of the same business', async () => {
  const { items } = await find('Zen Clinic Testville');
  assert.deepEqual([items[0].website, items[0].websiteSource], ['https://zen.example/', 'linked']);
  const other = (await find('Other Firm')).items[0];
  assert.deepEqual([other.website, other.possibleWebsite], ['', 'https://zen.example/']);
});

test('Google answers decide the status but are never saved or exported, and the limit holds', async () => {
  const reply = (extra) => () => Response.json({ places: [{ displayName: { text: "Gold's Gym" }, location: { latitude: 13.01, longitude: 77.6 }, ...extra }] });
  finderResult = () => ({ url: '', level: 'none' });
  googleReply = reply({ websiteUri: 'https://golds.example/' });
  const found = await (await post('/api/website/find', { id: 'gym-0002' })).json();
  assert.deepEqual([found.website, found.websiteSource, found.websiteStatus], ['https://golds.example/', 'google', 'yes']);
  assert.deepEqual((await find('gym', { website: 'yes' })).ids, ['gym-0001', 'gym-0002']);
  await post('/api/lead', { id: 'gym-0002', status: 'To call', note: '' });
  const saved = fs.readdirSync(dataDir).filter((f) => f.endsWith('.json')).map((f) => fs.readFileSync(path.join(dataDir, f), 'utf8')).join('');
  const csv = await (await get('/api/export', { q: 'gym', where: 'Testville' })).text();
  assert.ok(!saved.includes('golds.example') && !csv.includes('golds.example'));
  // Google knows the place and lists no website: now "no" is justified.
  googleReply = () => Response.json({ places: [{ displayName: { text: 'Far Gym' }, location: { latitude: 13.09, longitude: 77.69 } }] });
  assert.equal((await (await post('/api/website/find', { id: 'gym-0004' })).json()).websiteStatus, 'no');
  assert.deepEqual((await find('gym', { website: 'no' })).ids, ['gym-0004']);
  // Three lookups used (one by an earlier test): no more requests.
  googleReply = () => assert.fail('over the limit');
  assert.equal((await (await post('/api/website/find', { id: 'food-003' })).json()).websiteStatus, 'unknown');
});

test('Google matches need the same phone, or the same name nearby', () => {
  const business = { name: 'Train And Gain', phones: [{ dial: '+919147016485' }], lat: 22.6, lon: 88.47 };
  const at = (latitude, text, internationalPhoneNumber) => ({ location: { latitude, longitude: 88.47 }, displayName: { text }, internationalPhoneNumber });
  assert.ok(pickMatch(business, [at(22.601, 'TG Fitness', '+91 91470 16485')]));
  assert.ok(pickMatch(business, [at(22.601, 'Train & Gain Gym')]));
  assert.equal(pickMatch(business, [at(22.7, 'Train And Gain')]), null);
  assert.equal(pickMatch(business, [at(22.6, 'Train To Gain', '+91 91470 64994')]), null);
  assert.equal(pickMatch(business), null);
});

test('a typed postcode is recognised and kept in the label', () => {
  assert.equal(postcodeIn('Kolkata, West Bengal 700160'), '700160');
  assert.equal(postcodeIn('700136, Kolkata'), '700136');
  assert.equal(postcodeIn('Sector 5, Kolkata'), null);
  assert.equal(shortLabel('700160, Greater Kolkata, Kolkata, West Bengal, India'), '700160, Greater Kolkata, Kolkata, India');
});

test('a chain website is only suggested, unless it shows the branch contact details', () => {
  const branch = { ...trainAndGain, name: 'Kangaroo Kids International Preschool', category: 'Preschool', profiles: [], emails: [] };
  const option = candidates(branch).find((c) => c.host === 'kangarookids.in');
  assert.equal(option.brand, 'kangarookids');
  const page = '<p>Kangaroo Kids preschools in Mumbai, Kolkata and Delhi. Admissions open.</p>';
  assert.equal(judge(page, branch, false, option.brand), 'possible');
  assert.equal(judge(page.replace('Kolkata', 'Pune'), branch, false, option.brand), null);
  assert.equal(judge(page + '91470 16485', branch, false, option.brand), 'verified');
});

test('searches around a position without looking up the place name', async () => {
  const here = await (await post('/api/here', { lat: 13.010412, lon: 77.600391 })).json();
  assert.deepEqual(here, { label: 'Astra Tower, New Town, India', at: '13.01,77.6' });
  const result = await find('gym', { where: here.label, at: here.at, radius: '1' });
  assert.deepEqual([result.location, result.center, result.radiusKm], [here.label, { lat: 13.01, lon: 77.6 }, 1]);
  assert.ok(result.items.length && result.items.every((b) => b.distance <= 1));
  const [recent] = (await (await get('/api/home')).json()).recent;
  assert.deepEqual([recent.where, recent.position], [here.label, { lat: 13.01, lon: 77.6 }]);
  // Still usable when the name service is down.
  assert.deepEqual(await (await post('/api/here', { lat: -13, lon: 77 })).json(), { label: 'My location', at: '-13,77' });
  for (const body of [{}, { lat: 'x', lon: 1 }, { lat: 95, lon: 1 }, { lat: 1, lon: '' }]) assert.equal((await post('/api/here', body)).status, 400);
  assert.equal((await get('/api/search', { q: 'gym', where: 'x', at: '1' })).status, 400);
});

test('searches inside the results by name, type, address and phone', async () => {
  const all = await find('gym');
  assert.equal(all.matching, all.total);
  const named = await find('gym', { find: "GOLD'S" });
  assert.deepEqual(named.ids, ['gym-0002']);
  assert.deepEqual([named.total, named.matching, named.filtered, named.withWebsite + named.possibleWebsite + named.unknownWebsite + named.noWebsite], [all.total, 1, 1, 1]);
  assert.deepEqual((await find('gym', { find: 'gol gym' })).ids, ['gym-0002']); // part of a word, any order
  assert.deepEqual((await find('gym', { find: '99000 67512' })).ids, ['gym-0002']);
  assert.deepEqual((await find('gym', { find: '560001 main' })).ids, all.ids);
  assert.deepEqual((await find('gym', { find: 'far', phone: '1' })).ids, []);
  const none = await find('gym', { find: "x' OR true --" });
  assert.deepEqual([none.httpStatus, none.total, none.filtered], [200, all.total, 0]);
  assert.equal((await find('gym', { find: '%' })).filtered, all.total); // only punctuation: nothing to look for
  const csv = await (await get('/api/export', { q: 'gym', where: 'Testville', find: 'gold', format: 'csv' })).text();
  assert.equal(csv.trim().split('\n').length, 2);
});

// ---------- Running online (Vercel) ----------

// Stands in for MongoDB: one store used by several copies of the app.
async function sharedStorage(dir) {
  const store = await openStore({ dataDir: dir });
  const files = new Map();
  return Object.assign(store, {
    areas: async () => [...files.values()].map((f) => f.area),
    putArea: async (area, source) => { files.set(area.file, { area: structuredClone(area), data: fs.readFileSync(source) }); },
    getArea: async (file, target) => fs.writeFileSync(target, files.get(file).data),
    dropArea: async (file) => { files.delete(file); },
  });
}

async function onlineApp(store, dir) {
  const copy = await createApp({ dataDir: dir, online: true, password: 'correct horse', openStorage: async () => store, locate: async () => place });
  await new Promise((resolve) => copy.server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${copy.server.address().port}`;
  const call = (pathname, { body, cookie, from = '1.2.3.4', site } = {}) => fetch(url + pathname, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-forwarded-for': from, ...(cookie && { cookie }), ...(site && { 'sec-fetch-site': site }), ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });
  return { ...copy, call, stop: async () => { copy.server.closeAllConnections(); await new Promise((r) => copy.server.close(r)); copy.places.close(); } };
}

test('online: login protects everything, and copies share areas, leads and websites', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'business-finder-online-'));
  const store = await sharedStorage(path.join(root, 'store'));
  const [one, two] = [await onlineApp(store, path.join(root, 'one')), await onlineApp(store, path.join(root, 'two'))];
  t.after(async () => {
    await one.stop();
    await two.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });

  for (const address of ['/api/home', '/api/leads', '/api/search?q=gym&where=x', '/api/export?q=gym&where=x', '/api/website/preview?url=https://example.com']) {
    assert.equal((await one.call(address)).status, 401, address);
  }
  assert.equal((await one.call('/api/lead', { body: { id: 'gym-0001', status: 'Called' } })).status, 401);
  assert.equal((await one.call('/api/login', { body: { password: 'wrong' } })).status, 403);
  assert.equal((await one.call('/api/login', { body: { password: 'correct horse' }, site: 'cross-site' })).status, 403);

  const signedIn = await one.call('/api/login', { body: { password: 'correct horse' } });
  assert.equal(signedIn.status, 200);
  const header = signedIn.headers.get('set-cookie');
  assert.match(header, /HttpOnly; SameSite=Strict; Max-Age=\d+; Secure/);
  const cookie = header.split(';')[0];
  // The other copy accepts it as well; a changed or expired one is refused.
  assert.equal((await two.call('/api/home', { cookie })).status, 200);
  assert.equal((await two.call('/api/home', { cookie: cookie.slice(0, -2) + 'zz' })).status, 401);
  assert.equal((await two.call('/api/home', { cookie: cookie.replace(/=\d+/, '=9999999999999') })).status, 401);

  for (let i = 0; i < 10; i++) await one.call('/api/login', { body: { password: 'wrong' }, from: '6.6.6.6' });
  assert.equal((await two.call('/api/login', { body: { password: 'correct horse' }, from: '6.6.6.6' })).status, 429);
  assert.equal((await two.call('/api/login', { body: { password: 'correct horse' }, from: '7.7.7.7' })).status, 200);

  // The first copy prepares an area; the second one uses it without downloading.
  const release = { id: 'test', files: [], checked: Date.now() };
  one.places.index.release = { ...release };
  two.places.index.release = { ...release };
  const area = { ...app.places.index.areas[0] };
  area.size = fs.statSync(app.places.areaPath(area)).size;
  fs.copyFileSync(app.places.areaPath(area), one.places.areaPath(area));
  await one.places.share(area);
  const search = async (copy) => (await (await copy.call('/api/search?q=gym&where=Testville', { cookie })).json());
  const found = await search(two);
  assert.ok(found.items.length > 1, JSON.stringify(found));
  assert.ok(two.places.isLocal(area));

  const { id, lat, lon } = found.items.find((b) => b.id === 'gym-0002');
  assert.equal((await one.call('/api/website/set', { cookie, body: { id, lat, lon, url: 'https://golds.example/' } })).status, 200);
  assert.equal((await one.call('/api/lead', { cookie, body: { id, lat, lon, status: 'Called', note: '' } })).status, 200);
  assert.equal((await search(two)).items.find((b) => b.id === id).website, 'https://golds.example/');
  assert.equal((await (await two.call('/api/leads', { cookie })).json()).length ?? 1, 1);
});

test('online: says what is missing, and vercel.json matches the server', async () => {
  assert.match(setupProblem({}), /MONGODB_URI/);
  assert.match(setupProblem({ mongoUri: 'x', password: 'short' }), /APP_PASSWORD/);
  assert.equal(setupProblem({ mongoUri: 'x', password: 'long enough' }), null);
  const config = JSON.parse(fs.readFileSync(new URL('../vercel.json', import.meta.url)));
  assert.equal(config.headers[0].headers[0].value, PAGE_POLICY);
});

test('online: a failed download says which step went wrong', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'business-finder-remote-'));
  const places = new PlaceStore(dir, { shared: { areas: async () => [] } });
  await places.open();
  t.after(() => { places.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 403 }));
  const release = { id: 'test', files: [{ url: 'https://example.com/x.parquet', bbox: [77, 12, 78, 14] }] };
  await assert.rejects(places.download(box, release), /Details: fetching the network extension: extensions\.duckdb\.org answered 403/);
});
