// Optional: asks Google's official Places API whether a business has a website.
// Google's terms do not allow keeping its content, so answers live in memory only and are never
// written to the database or to export files. The monthly limit keeps use inside the free allowance.
import { squash } from './finder.js';

const ENDPOINT = 'https://places.googleapis.com/v1/places:searchText';
const FIELDS = ['displayName', 'websiteUri', 'internationalPhoneNumber', 'location', 'googleMapsUri'].map((f) => `places.${f}`).join(',');

const lastDigits = (text) => String(text || '').replace(/\D/g, '').slice(-9);

function metresApart(a, b) {
  const rad = Math.PI / 180;
  const x = (b.lon - a.lon) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  const y = (b.lat - a.lat) * rad;
  return Math.hypot(x, y) * 6371000;
}

// Google may return a different business; accept one only if the phone, or the name and position, agree.
export function pickMatch(business, places = []) {
  const phones = business.phones.map((p) => lastDigits(p.dial)).filter((d) => d.length === 9);
  const name = squash(business.name);
  const sameName = (place) => {
    const other = squash(place.displayName?.text);
    return other.length >= 4 && name.length >= 4 && (other.includes(name) || name.includes(other));
  };
  const near = (place, metres) => place.location && metresApart(business, { lat: place.location.latitude, lon: place.location.longitude }) <= metres;
  return places.find((p) => phones.includes(lastDigits(p.internationalPhoneNumber)) && near(p, 5000))
    || places.find((p) => sameName(p) && near(p, 400)) || null;
}

export class GoogleCheck {
  // store needs addUsage(month) -> new count, and usage(month) -> count
  constructor({ key, limit = 1000, store, request = fetch }) {
    Object.assign(this, { key, limit, store, request });
    this.used = 0;
    this.problem = '';
  }

  month() {
    return new Date().toISOString().slice(0, 7);
  }

  async open() {
    if (this.key) this.used = await this.store.usage(this.month());
  }

  get enabled() {
    return Boolean(this.key) && !this.problem && this.used < this.limit;
  }

  // Resolves to { url, mapUrl } for a matching place (url may be ''), or null if Google has no clear match.
  async look(business) {
    // Count first: a request that fails half-way may still be billed.
    this.used = await this.store.addUsage(this.month());
    if (this.used > this.limit) return null;
    const response = await this.request(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': this.key, 'X-Goog-FieldMask': FIELDS },
      body: JSON.stringify({
        textQuery: [business.name, business.address || business.city].filter(Boolean).join(', ').slice(0, 250),
        pageSize: 5,
        locationBias: { circle: { center: { latitude: business.lat, longitude: business.lon }, radius: 1000 } },
      }),
      signal: AbortSignal.timeout(12000),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message = body.error?.message || `Error ${response.status}`;
      // A wrong key or missing billing will not fix itself: stop instead of repeating it for every business.
      if ([400, 401, 403].includes(response.status)) this.problem = message;
      throw new Error(`Google: ${message}`);
    }
    const match = pickMatch(business, body.places);
    return match && { url: match.websiteUri || '', mapUrl: match.googleMapsUri || '' };
  }

  status() {
    if (!this.key) return 'off';
    if (this.problem) return `stopped (${this.problem})`;
    return `${this.used.toLocaleString('en')} of ${this.limit.toLocaleString('en')} free checks used this month`;
  }
}
