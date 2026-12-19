// Turns a typed location into coordinates. Nominatim first, Photon as backup. Both are free.
import { getJson, UserError } from './net.js';

const cache = new Map();
let queue = Promise.resolve();
let lastCall = 0;

// Nominatim's usage policy allows at most one request per second.
function throttled(fn) {
  const run = queue.then(async () => {
    const wait = lastCall + 1100 - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    lastCall = Date.now();
    return fn();
  });
  queue = run.catch(() => {});
  return run;
}

function remember(key, value) {
  if (cache.size >= 500) cache.delete(cache.keys().next().value);
  cache.set(key, value);
  return value;
}

async function nominatim(text) {
  const params = new URLSearchParams({ q: text, format: 'jsonv2', limit: '1', 'accept-language': 'en' });
  const [hit] = await throttled(() => getJson('https://nominatim.openstreetmap.org/search?' + params));
  if (!hit) return null;
  const [south, north, west, east] = hit.boundingbox.map(Number);
  return { label: hit.display_name, lat: Number(hit.lat), lon: Number(hit.lon), box: { south, north, west, east } };
}

// Names the place at a position. Returns '' when there is no name for it (at sea, for example).
export async function placeName(lat, lon) {
  const params = new URLSearchParams({ lat, lon, zoom: '16', format: 'jsonv2', 'accept-language': 'en' });
  const hit = await throttled(() => getJson('https://nominatim.openstreetmap.org/reverse?' + params));
  return hit?.display_name || '';
}

export function fromPhoton(feature) {
  const p = feature.properties;
  const [lon, lat] = feature.geometry.coordinates;
  const label = [...new Set([p.name, p.district, p.city, p.county, p.state, p.country].filter(Boolean))].join(', ');
  // Photon's extent order is west, north, east, south.
  const box = p.extent ? { west: p.extent[0], north: p.extent[1], east: p.extent[2], south: p.extent[3] } : null;
  return { label, lat, lon, box };
}

async function photon(text, limit, layers = []) {
  const params = new URLSearchParams({ q: text, limit: String(limit), lang: 'en' });
  for (const layer of layers) params.append('layer', layer);
  const data = await getJson('https://photon.komoot.io/api/?' + params, { timeout: 8000 });
  return data.features.map(fromPhoton);
}

const squash = (text) => text.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

// Photon returns its nearest guess even when it is a different place ("Eco Park" for "eco space"),
// so every word that was typed must appear in the answer.
export function matchesEveryWord(text, label) {
  const target = squash(label);
  return text.split(/[\s,]+/).map(squash).filter((w) => w.length > 2).every((w) => target.includes(w));
}

// "eco space kolkata" -> "ecospace kolkata", "eco spacekolkata"
export function joinedSpellings(text) {
  const words = text.split(/\s+/);
  return words.slice(0, 3).flatMap((word, i) => (i + 1 < words.length && !word.endsWith(',')
    ? [[...words.slice(0, i), word + words[i + 1], ...words.slice(i + 2)].join(' ')] : []));
}

export function shortLabel(label) {
  const parts = label.split(', ').filter((p, i, all) => all.indexOf(p) === i && !(i > 0 && /^\d[\d -]*$/.test(p)) && !/corporation|\b(district|division|taluk|tehsil|subdistrict)\b/i.test(p));
  return (parts.length > 4 ? [...parts.slice(0, 3), parts.at(-1)] : parts).join(', ');
}

// The postcode in "Kolkata, West Bengal 700160", or null.
export const postcodeIn = (text) => /(?:^|[\s,-])(\d{5,6})\s*(?:,|$)/.exec(text)?.[1] || null;

const kmApart = (a, b) => KM_PER_DEGREE * Math.hypot(a.lat - b.lat, (a.lon - b.lon) * Math.cos((a.lat * Math.PI) / 180));

// Nominatim may ignore a postcode and answer with the whole city. Then use the postcode's own area.
async function usePostcode(text, place) {
  const code = postcodeIn(text);
  if (!code || !place || place.label.includes(code)) return place;
  const size = kmApart({ lat: place.box.south, lon: place.box.west }, { lat: place.box.north, lon: place.box.east });
  if (size < 3) return place; // An exact building or street is better than its postcode.
  const area = await nominatim(`${code}, ${place.label.split(', ').at(-1)}`);
  return area?.label.includes(code) && kmApart(area, place) < 100 ? area : place;
}

// findLandmark(name, city) looks a place up among the businesses of a city; see server.js.
export async function geocode(text, findLandmark) {
  const key = text.toLowerCase();
  if (cache.has(key)) return cache.get(key);
  let place = null;
  let answered = false;
  try {
    place = await nominatim(text);
    answered = true;
    place = await usePostcode(text, place);
    for (const spelling of place ? [] : joinedSpellings(text)) {
      place ||= await nominatim(spelling);
    }
  } catch (error) {
    console.warn('Nominatim failed:', error.message);
  }
  if (!place) {
    try {
      place = (await photon(text, 5)).find((p) => matchesEveryWord(text, p.label)) || null;
      answered = true;
    } catch (error) {
      console.warn('Photon failed:', error.message);
    }
  }
  if (!place && findLandmark) place = await landmarkIn(text, findLandmark);
  if (place) return remember(key, place);
  if (!answered) throw new UserError('The location service is not responding. Check your internet connection and try again.', 502);
  throw new UserError(`Could not find the location "${text}". Try adding the city or country.`, 404);
}

// "Astra Tower, Kolkata": find the city from the last words, then the landmark inside it.
async function landmarkIn(text, findLandmark) {
  const words = text.split(/[\s,]+/).filter(Boolean);
  for (let size = 1; size <= Math.min(2, words.length - 1); size++) {
    const city = await nominatim(words.slice(-size).join(' ')).catch(() => null);
    const landmark = city && await findLandmark(words.slice(0, -size).join(' '), city).catch(() => null);
    if (landmark) return landmark;
  }
  return null;
}

export async function suggestPlaces(text) {
  const key = 'suggest:' + text.toLowerCase();
  if (cache.has(key)) return cache.get(key);
  const places = await photon(text, 8, ['city', 'district', 'locality', 'county']);
  return remember(key, [...new Set(places.map((p) => p.label))].slice(0, 6));
}

const KM_PER_DEGREE = 111.2;
const MAX_RADIUS_KM = 30;
const MIN_RADIUS_KM = 1;

export function boxAround(lat, lon, km) {
  const dy = km / KM_PER_DEGREE;
  const dx = dy / Math.max(0.05, Math.cos((lat * Math.PI) / 180));
  return { south: lat - dy, north: lat + dy, west: lon - dx, east: lon + dx };
}

// Decides which rectangle to search. radiusKm = null means "the whole place".
export function searchArea(place, radiusKm) {
  const around = (km, limited = false) => ({ box: boxAround(place.lat, place.lon, km), radiusKm: km, limited });
  if (radiusKm) return around(Math.min(radiusKm, MAX_RADIUS_KM));
  const { box } = place;
  if (!box) return around(3);
  const halfHeight = ((box.north - box.south) * KM_PER_DEGREE) / 2;
  const halfWidth = ((box.east - box.west) * KM_PER_DEGREE * Math.cos((place.lat * Math.PI) / 180)) / 2;
  const size = Math.max(halfHeight, halfWidth);
  if (size > 150) {
    throw new UserError(`"${place.label}" is too large to search at once. Enter a city, district or neighbourhood.`);
  }
  if (size > MAX_RADIUS_KM) return around(MAX_RADIUS_KM, true);
  if (size < MIN_RADIUS_KM) return around(MIN_RADIUS_KM);
  return { box, radiusKm: null, limited: false };
}
