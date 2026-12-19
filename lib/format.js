// Turns raw data rows into what the screen and the export files show.
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import writeExcelFile from 'write-excel-file/node';
import { categoryLabel } from './categories.js';

export const LEAD_STATUSES = ['', 'To call', 'Called', 'No answer', 'Follow up', 'Interested', 'Not interested'];

export function formatPhone(raw, country) {
  const parsed = parsePhoneNumberFromString(String(raw), country || undefined);
  if (parsed?.isPossible()) return { text: parsed.formatInternational(), dial: parsed.number };
  const digits = String(raw).replace(/[^\d+]/g, '');
  // Short codes such as 100 or 1800-style numbers are still worth showing as published.
  return digits.length >= 3 ? { text: String(raw).trim(), dial: digits } : null;
}

export function confidenceLabel(value) {
  if (value == null) return 'Unknown';
  return value >= 0.75 ? 'High' : value >= 0.45 ? 'Medium' : 'Low';
}

const SOURCES = { listed: 'Public listing', verified: 'Found and verified', manual: 'Entered by you', linked: 'Another listing of this business', google: 'On Google (open the app to see it)' };
const ANSWERS = { yes: 'Yes', no: 'No', possible: 'Needs confirming', unknown: 'Unknown' };

export function toBusiness(row, lead = {}) {
  const phones = [];
  for (const raw of row.phones) {
    const phone = formatPhone(raw, row.country);
    if (phone && !phones.some((p) => p.dial === phone.dial)) phones.push(phone);
  }
  const address = [row.street, row.city, row.postcode].filter(Boolean)
    .filter((part, i, all) => i === 0 || !all[0].toLowerCase().includes(String(part).toLowerCase())).join(', ');
  const mapQuery = [row.name, row.street, row.city].filter(Boolean).join(', ');
  return {
    id: row.id,
    name: row.name,
    category: categoryLabel(row.category),
    phones,
    website: row.website || '',
    websiteSource: row.website_source || '',
    possibleWebsite: row.possible_website || '',
    websiteStatus: row.website_status || (row.website ? 'yes' : 'unknown'),
    profiles: row.profiles.filter((url) => /^https?:\/\//i.test(url)),
    emails: row.emails,
    address,
    city: row.city || '',
    region: row.region || '',
    postcode: row.postcode || '',
    country: row.country || '',
    lat: Math.round(row.lat * 1e6) / 1e6,
    lon: Math.round(row.lon * 1e6) / 1e6,
    distance: row.distance,
    confidence: confidenceLabel(row.confidence),
    temporarilyClosed: row.status === 'temporarily_closed',
    mapUrl: 'https://www.google.com/maps/search/?' + new URLSearchParams({ api: '1', query: mapQuery || `${row.lat},${row.lon}` }),
    lead: { status: lead.status || '', note: lead.note || '' },
  };
}

const COLUMNS = [
  ['Name', 34, (b) => b.name],
  ['Category', 24, (b) => b.category],
  ['Phone', 20, (b) => b.phones[0]?.text],
  ['Other phones', 22, (b) => b.phones.slice(1).map((p) => p.text).join('; ')],
  ['Has website', 16, (b) => ANSWERS[b.websiteStatus]],
  // Google's terms do not allow exporting its content, so an address known only from Google is left out.
  ['Website', 36, (b) => (b.websiteSource === 'google' ? '' : b.website)],
  ['Website source', 18, (b) => SOURCES[b.websiteSource]],
  ['Possible website (unconfirmed)', 32, (b) => b.possibleWebsite],
  ['Email', 30, (b) => b.emails.join('; ')],
  ['Social / listing pages', 36, (b) => b.profiles.join('; ')],
  ['Address', 44, (b) => b.address],
  ['City', 18, (b) => b.city],
  ['Region', 12, (b) => b.region],
  ['Postcode', 12, (b) => b.postcode],
  ['Country', 10, (b) => b.country],
  ['Distance (km)', 13, (b) => Math.round(b.distance * 100) / 100],
  ['Data confidence', 15, (b) => b.confidence],
  ['Call status', 15, (b) => b.lead.status],
  ['Note', 30, (b) => b.lead.note],
  ['Latitude', 12, (b) => b.lat],
  ['Longitude', 12, (b) => b.lon],
  ['Map link', 40, (b) => b.mapUrl],
];

function csvCell(value) {
  if (value == null || value === '') return '';
  if (typeof value === 'number') return String(value);
  let text = String(value);
  // Stop spreadsheet programs from running text as a formula; plain phone numbers are safe as they are.
  if (/^[=+\-@\t\r]/.test(text) && !/^\+[\d ()-]+$/.test(text)) text = "'" + text;
  return /[",;\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(businesses) {
  const lines = [COLUMNS.map(([title]) => title), ...businesses.map((b) => COLUMNS.map(([, , get]) => get(b)))];
  // The byte order mark makes Excel read the file as UTF-8.
  return '\uFEFF' + lines.map((line) => line.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export function toExcel(businesses) {
  const header = COLUMNS.map(([value]) => ({ value, fontWeight: 'bold' }));
  const rows = businesses.map((b) => COLUMNS.map(([, , get]) => {
    const value = get(b);
    if (value == null || value === '') return null;
    // Excel allows at most 32,767 characters in a cell.
    return typeof value === 'number' ? { value, type: Number } : { value: String(value).slice(0, 32000), type: String };
  }));
  return writeExcelFile([header, ...rows], {
    sheet: 'Businesses',
    columns: COLUMNS.map(([, width]) => ({ width })),
    stickyRowsCount: 1,
  }).toBuffer();
}
