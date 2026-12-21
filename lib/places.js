// Business data: Overture Maps Foundation "places", free and without an API key.
// An area is downloaded once, stored in data/cache, and then searched locally with DuckDB.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DuckDBInstance } from '@duckdb/node-api';
import { getJson, UserError } from './net.js';
import { prepareRemote, step } from './remote.js';
import { lookupCategory, singularPhrase } from './categories.js';

const STAC = 'https://stac.overturemaps.org';
const CACHE_VERSION = 1; // Raise this when the cached columns change.
const MAX_CACHED_AREAS = 40;
const MAX_SHARED_BYTES = 250 * 1024 * 1024; // The free MongoDB Atlas plan holds 512 MB.
const MAX_TEMP_BYTES = 300 * 1024 * 1024; // Vercel offers 500 MB of temporary space.
const DAY = 24 * 60 * 60 * 1000;

// Links to these sites are profiles or listings, not a business's own website.
const NOT_OFFICIAL = [
  'facebook', 'fb', 'instagram', 'twitter', 'x', 'linkedin', 'youtube', 'youtu', 'tiktok', 'pinterest', 'whatsapp', 'wa', 't',
  'google', 'goo', 'g', 'linktr', 'bit', 'justdial', 'zomato', 'swiggy', 'yelp', 'tripadvisor', 'indiamart', 'sulekha',
  'booking', 'airbnb', 'foursquare', 'practo', 'magicpin', 'ubereats', 'doordash', 'deliveroo', 'just-eat', 'opentable',
];
export const NOT_OFFICIAL_REGEX = `^https?://([a-z0-9-]+\\.)*(${NOT_OFFICIAL.join('|')})\\.(com|co|in|me|ee|ly|be|gl|page|uk|co\\.uk|co\\.in)([/?#:]|$)`;

const quote = (value) => `'${String(value).replace(/'/g, "''")}'`;
const list = (items) => `[${items.map(quote).join(', ')}]`;
const sqlPath = (file) => quote(file.replace(/\\/g, '/'));

// Lower-case, no accents, no punctuation, one space either side of every word.
const NORM_MACRO = `CREATE OR REPLACE MACRO norm(s) AS
  ' ' || trim(regexp_replace(regexp_replace(lower(strip_accents(coalesce(s, ''))), '[''’\`.]', '', 'g'), '[^\\p{L}\\p{N}\\p{M}]+', ' ', 'g')) || ' '`;

const COLUMNS = `id, name, category, phones, website, website_source, possible_website, website_status, profiles, emails, street, city, region,
  postcode, country, confidence, status, lat, lon`;

export class PlaceStore {
  // shared: storage with areas/putArea/getArea/dropArea (lib/store.js), for running without a lasting disk.
  constructor(dataDir, { shared = null } = {}) {
    this.shared = shared;
    this.dir = path.join(dataDir, 'cache');
    this.indexFile = path.join(this.dir, 'index.json');
    this.pending = new Map();
  }

  async open() {
    fs.mkdirSync(this.dir, { recursive: true });
    this.index = { version: CACHE_VERSION, release: null, areas: [] };
    try {
      const saved = JSON.parse(fs.readFileSync(this.indexFile, 'utf8'));
      if (saved.version === CACHE_VERSION) this.index = saved;
    } catch {
      // No cache yet.
    }
    if (this.shared) this.index.areas = await this.shared.areas();
    else this.index.areas = this.index.areas.filter((a) => this.isLocal(a));
    this.db = await DuckDBInstance.create();
    this.local = await this.db.connect();
    if (this.shared) {
      // Only the temporary folder is writable, and memory is limited to 2 GB.
      const folder = sqlPath(this.dir);
      await this.local.run(`SET home_directory = ${folder}; SET extension_directory = ${folder}; SET temp_directory = ${folder}; SET memory_limit = '1300MB'`);
    }
    await this.local.run(NORM_MACRO);
    // Websites that were found or entered after the fact; see lib/finder.js.
    await this.local.run('CREATE TABLE found (id VARCHAR PRIMARY KEY, found_url VARCHAR, level VARCHAR)');
    // Answers from Google, for this session only; a NULL address means Google lists no website.
    await this.local.run('CREATE TABLE google (id VARCHAR PRIMARY KEY, google_url VARCHAR)');
    await this.local.run('CREATE TABLE linked (id VARCHAR PRIMARY KEY, linked_url VARCHAR, sure BOOLEAN)');
    this.linkedAreas = new Map();
  }

  async setWebsites(sites) {
    for (let i = 0; i < sites.length; i += 500) {
      const values = sites.slice(i, i + 500).map((s) => `(${quote(s.id)}, ${s.url ? quote(s.url) : 'NULL'}, ${quote(s.level)})`);
      await this.local.run(`INSERT OR REPLACE INTO found VALUES ${values.join(', ')}`);
    }
  }

  async setGoogle(id, url) {
    await this.local.run(`INSERT OR REPLACE INTO google VALUES (${quote(id)}, ${url ? quote(url) : 'NULL'})`);
  }

  // Many businesses are listed more than once, and often only one entry has the website. Borrow it from an
  // entry with the same phone number (certain if the names also agree) or exactly the same name and category.
  linkListings(file) {
    if (!this.linkedAreas.has(file)) {
      const source = `read_parquet(${sqlPath(path.join(this.dir, file))})`;
      const run = this.local.run(`INSERT OR IGNORE INTO linked
        WITH sites AS (SELECT name_n, category, phones, website, confidence FROM ${source}
          WHERE regexp_matches(website, '^https?://[^/]+[.][a-z]{2,}', 'i') AND NOT regexp_matches(website, '^https?://(share[.]google|(www[.])?(askapollo|practo)[.]com)/', 'i')),
        bare AS (SELECT id, name_n, category, phones FROM ${source} WHERE website IS NULL),
        by_phone AS (
          SELECT b.id, s.website, s.confidence,
            contains(replace(s.name_n, ' ', ''), replace(b.name_n, ' ', '')) OR contains(replace(b.name_n, ' ', ''), replace(s.name_n, ' ', '')) AS sure
          FROM (SELECT *, unnest(phones) AS phone FROM bare) b JOIN (SELECT *, unnest(phones) AS phone FROM sites) s USING (phone)
        ), by_name AS (
          SELECT b.id, s.website, s.confidence, false AS sure FROM bare b JOIN sites s ON b.name_n = s.name_n AND b.category = s.category
          WHERE len(b.name_n) >= 8
        )
        SELECT id, website, sure FROM (SELECT * FROM by_phone UNION ALL SELECT * FROM by_name)
        QUALIFY row_number() OVER (PARTITION BY id ORDER BY sure DESC, confidence DESC NULLS LAST, website) = 1`);
      this.linkedAreas.set(file, run);
      run.catch(() => this.linkedAreas.delete(file));
    }
    return this.linkedAreas.get(file);
  }

  areaPath(area) {
    return path.join(this.dir, area.file);
  }

  isLocal(area) {
    return fs.existsSync(this.areaPath(area));
  }

  // Gets a shared area onto this machine.
  async fetchArea(area) {
    if (this.isLocal(area)) return;
    if (!this.pending.has(area.file)) {
      this.makeRoom(area);
      const temp = `${this.areaPath(area)}.${randomUUID()}.tmp`;
      this.pending.set(area.file, this.shared.getArea(area.file, temp)
        .then(() => fs.renameSync(temp, this.areaPath(area)))
        .catch((error) => {
          fs.rmSync(temp, { force: true });
          throw error;
        })
        .finally(() => this.pending.delete(area.file)));
    }
    await this.pending.get(area.file);
  }

  // Removes the oldest temporary files so that this area fits.
  makeRoom(area) {
    const local = this.index.areas.filter((a) => a !== area && this.isLocal(a));
    let total = (area.size || 0) + local.reduce((sum, a) => sum + a.size, 0);
    for (const old of local) {
      if (total <= MAX_TEMP_BYTES) return;
      fs.rmSync(this.areaPath(old), { force: true });
      total -= old.size;
    }
  }

  // One business by id, from any downloaded area. The position helps to find the right shared area.
  async byId(id, position) {
    if (this.shared && position) {
      const holds = (a) => a.box.south <= position.lat && a.box.north >= position.lat && a.box.west <= position.lon && a.box.east >= position.lon;
      if (!this.index.areas.some(holds)) this.index.areas = await this.shared.areas();
      const areas = this.index.areas.filter(holds).sort((a, b) => this.isLocal(b) - this.isLocal(a) || a.size - b.size);
      if (areas[0]) await this.fetchArea(areas[0]).catch((error) => console.warn('Could not load a shared area:', error.message));
    }
    const local = this.index.areas.filter((a) => this.isLocal(a));
    if (!local.length) return null;
    const files = local.map((a) => this.areaPath(a).replace(/\\/g, '/'));
    const [place] = await this.rows(`SELECT filename FROM read_parquet(${list(files)}, filename = true) WHERE id = ${quote(id)} LIMIT 1`);
    if (!place) return null;
    await this.linkListings(path.basename(place.filename));
    const [row] = await this.rows(`SELECT ${COLUMNS}, 0.0 AS distance FROM (${this.withFound(`read_parquet(${list(files)})`)}) WHERE id = ${quote(id)} LIMIT 1`);
    return row || null;
  }

  // What you entered wins, then the public listing, then what was proved or borrowed, then Google.
  // website_status: yes, possible (needs a person), no (confirmed), unknown (nobody has confirmed either way).
  withFound(source) {
    return `SELECT * EXCLUDE (listed_website, found_url, level, google_id, google_url, linked_url, sure),
        CASE WHEN website IS NOT NULL THEN 'yes' WHEN possible_website IS NOT NULL THEN 'possible'
          WHEN level = 'manual' OR google_id IS NOT NULL THEN 'no' ELSE 'unknown' END AS website_status
      FROM (SELECT *,
        CASE WHEN level = 'manual' THEN found_url ELSE coalesce(listed_website, CASE WHEN level = 'verified' THEN found_url END,
          CASE WHEN sure THEN linked_url END, google_url) END AS website,
        CASE WHEN level = 'manual' THEN 'manual' WHEN listed_website IS NOT NULL THEN 'listed' WHEN level = 'verified' THEN 'verified'
          WHEN sure THEN 'linked' WHEN google_url IS NOT NULL THEN 'google' END AS website_source,
        CASE WHEN level = 'manual' OR listed_website IS NOT NULL OR level = 'verified' OR sure OR google_url IS NOT NULL THEN NULL
          WHEN level = 'possible' THEN found_url ELSE linked_url END AS possible_website
      FROM (SELECT b.* EXCLUDE (website), b.website AS listed_website, f.found_url, f.level, g.id AS google_id, g.google_url, l.linked_url, l.sure
        FROM ${source} b LEFT JOIN found f ON f.id = b.id LEFT JOIN google g ON g.id = b.id LEFT JOIN linked l ON l.id = b.id))`;
  }

  // A building or business used as a location, for example "Ecospace".
  async landmark(name, area, box) {
    const target = quote((await this.rows(`SELECT replace(norm(${quote(name)}), ' ', '') AS t`))[0].t);
    if (target.length < 6) return null;
    const [row] = await this.rows(`SELECT name, city, lat, lon FROM read_parquet(${sqlPath(this.areaPath(area))})
      WHERE contains(replace(name_n, ' ', ''), ${target}) AND lat BETWEEN ${box.south} AND ${box.north} AND lon BETWEEN ${box.west} AND ${box.east}
      ORDER BY len(name_n), confidence DESC NULLS LAST, id LIMIT 1`);
    return row ? { label: [row.name, row.city].filter(Boolean).join(', '), lat: row.lat, lon: row.lon, box: null } : null;
  }

  close() {
    this.local?.closeSync();
    this.db?.closeSync();
  }

  async rows(sql) {
    return (await this.local.runAndReadAll(sql)).getRowObjectsJson();
  }

  saveIndex() {
    const temp = this.indexFile + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(this.index));
    fs.renameSync(temp, this.indexFile);
  }

  // Overture publishes monthly and keeps only recent releases online, so look up the latest one daily.
  async currentRelease() {
    const known = this.index.release;
    if (known && Date.now() - known.checked < DAY) return known;
    try {
      const { latest } = await getJson(`${STAC}/catalog.json`);
      if (known?.id === latest) {
        known.checked = Date.now();
      } else {
        const base = `${STAC}/${latest}/places/place/`;
        const collection = await getJson(base + 'collection.json');
        const items = collection.links.filter((l) => l.rel === 'item').map((l) => new URL(l.href, base).href);
        const files = await Promise.all(items.map(async (href) => {
          const item = await getJson(href);
          const url = item.assets?.aws?.href;
          if (!url?.startsWith('https://') || item.bbox?.length !== 4) throw new Error('unexpected file index format');
          return { url, bbox: item.bbox };
        }));
        if (!files.length) throw new Error('empty file index');
        this.index.release = { id: latest, files, checked: Date.now() };
      }
      this.saveIndex();
    } catch (error) {
      console.warn('Could not check for a new data release:', error.message);
      if (!known) throw new UserError('The business data service is not responding. Check your internet connection and try again.', 502);
    }
    return this.index.release;
  }

  findArea(box, releaseId) {
    return this.index.areas.find((a) => a.release === releaseId && a.box.south <= box.south && a.box.north >= box.north
      && a.box.west <= box.west && a.box.east >= box.east);
  }

  // Returns the cached area that covers the box, downloading it first if needed.
  async ensureArea(box) {
    const release = await this.currentRelease();
    let found = this.findArea(box, release.id);
    if (this.shared) {
      if (!found) {
        this.index.areas = await this.shared.areas(); // Another copy of the app may have it by now.
        found = this.findArea(box, release.id);
      }
      if (found) {
        await this.fetchArea(found).catch((error) => {
          console.warn('Could not load a shared area:', error.message);
          this.index.areas = this.index.areas.filter((a) => a !== found);
          found = null;
        });
      }
    }
    if (found) return { area: found, downloaded: false };
    const key = JSON.stringify(box);
    if (!this.pending.has(key)) {
      this.pending.set(key, this.download(box, release).finally(() => this.pending.delete(key)));
    }
    return { area: await this.pending.get(key), downloaded: true };
  }

  async download(box, release) {
    const files = release.files.filter(({ bbox: b }) => b[0] <= box.east && b[2] >= box.west && b[1] <= box.north && b[3] >= box.south);
    if (!files.length) throw new UserError('No business data is available for this location.', 404);
    const connection = await this.db.connect();
    const timer = setTimeout(() => connection.interrupt(), 150000);
    try {
      await prepareRemote(connection, this.shared && this.dir);
      await connection.run('SET threads = ' + (this.shared ? 8 : 16) + '; SET http_retries = 4; SET preserve_insertion_order = false;');
      const area = await step('reading the business data', () => this.buildArea(connection, `read_parquet(${list(files.map((f) => f.url))})`, box, release.id));
      if (this.shared) await this.share(area);
      this.index.areas.push(area);
      if (!this.shared) this.prune(release.id);
      this.saveIndex();
      return area;
    } catch (error) {
      console.error(`Area download failed (${error.step || 'preparing'}):`, error.message);
      // Online there is no console window to look at, so say what happened. Only signed-in people get here.
      const detail = this.shared ? ` Details: ${error.step || 'preparing'}: ${error.message.replace(/\s+/g, ' ').slice(0, 300)}` : '';
      throw new UserError(`Downloading business data for this area failed or took too long. Try again, or choose a smaller radius.${detail}`, 502);
    } finally {
      clearTimeout(timer);
      connection.closeSync();
    }
  }

  // Copies one rectangle from `source` into a local file with the columns searches need.
  async buildArea(connection, source, box, releaseId) {
    const file = randomUUID() + '.parquet';
    const target = path.join(this.dir, file);
    try {
      await connection.run(`COPY (
        WITH raw AS (
          SELECT id, names.primary AS name, brand.names.primary AS brand,
            coalesce(taxonomy.primary, basic_category) AS category,
            list_distinct(list_filter(list_concat(coalesce(taxonomy.hierarchy, []), [taxonomy.primary, basic_category]), lambda x: x IS NOT NULL)) AS categories,
            coalesce(phones, []) AS phones, coalesce(websites, []) AS websites,
            coalesce(socials, []) AS socials, coalesce(emails, []) AS emails,
            addresses[1].freeform AS street, addresses[1].locality AS city, addresses[1].region AS region,
            addresses[1].postcode AS postcode, addresses[1].country AS country,
            confidence, operating_status AS status, bbox.ymin AS lat, bbox.xmin AS lon
          FROM ${source}
          WHERE bbox.xmin BETWEEN ${box.west} AND ${box.east} AND bbox.ymin BETWEEN ${box.south} AND ${box.north}
            AND names.primary IS NOT NULL AND coalesce(operating_status, '') <> 'permanently_closed'
        ), enriched AS (
          SELECT *, norm(name) AS name_n, norm(brand) AS brand_n,
            coalesce(array_to_string(list_transform(categories, lambda c: ' ' || replace(c, '_', ' ') || ' '), '|'), '') AS category_text,
            list_filter(websites, lambda w: regexp_matches(w, '^https?://', 'i') AND NOT regexp_matches(w, ${quote(NOT_OFFICIAL_REGEX)}, 'i'))[1] AS website,
            list_distinct(list_concat(socials, list_filter(websites, lambda w: regexp_matches(w, ${quote(NOT_OFFICIAL_REGEX)}, 'i')))) AS profiles
          FROM raw
        )
        SELECT * EXCLUDE (websites, socials) FROM enriched
        -- The same business is often listed twice at the same spot; keep the most complete entry.
        QUALIFY row_number() OVER (
          PARTITION BY name_n, round(lat, 3), round(lon, 3)
          ORDER BY (website IS NOT NULL)::INT + (len(phones) > 0)::INT DESC, confidence DESC, id) = 1
      ) TO ${sqlPath(target)} (FORMAT parquet, COMPRESSION zstd)`);
    } catch (error) {
      fs.rmSync(target, { force: true });
      throw error;
    }
    return { file, box, release: releaseId, created: Date.now(), size: fs.statSync(target).size };
  }

  // Saves a new area for the other copies of the app, dropping old releases and the oldest areas to stay within the limit.
  // The search itself works without this, so a failure is only logged.
  async share(area) {
    try {
      this.makeRoom(area);
      const stored = await this.shared.areas();
      let total = area.size + stored.reduce((sum, a) => sum + a.size, 0);
      for (const old of stored) {
        if (old.release === area.release && total <= MAX_SHARED_BYTES) continue;
        await this.shared.dropArea(old.file);
        total -= old.size;
      }
      if (area.size <= MAX_SHARED_BYTES) await this.shared.putArea(area, this.areaPath(area));
    } catch (error) {
      console.warn('Could not share the area:', error.message);
    }
  }

  prune(releaseId) {
    const keep = this.index.areas.filter((a) => a.release === releaseId).slice(-MAX_CACHED_AREAS);
    for (const area of this.index.areas) {
      if (keep.includes(area)) continue;
      try {
        fs.rmSync(path.join(this.dir, area.file), { force: true });
      } catch {
        // Still being read by another search; a harmless leftover.
      }
    }
    this.index.areas = keep;
  }

  // Ranks each business: category matches first, then matches on the business name.
  async scoreExpression(query) {
    const [{ raw }] = await this.rows(`SELECT trim(norm(${quote(query)})) AS raw`);
    if (!raw) throw new UserError('Enter a business type or name.');
    const phrase = singularPhrase(raw);
    const known = lookupCategory(raw);
    const forms = (text) => [...new Set([text, singularPhrase(text), singularPhrase(text) + 's'])];
    const inName = (texts) => texts.map((t) => `contains(name_n, ${quote(` ${t} `)}) OR contains(brand_n, ${quote(` ${t} `)})`).join(' OR ');
    const everyWord = raw.split(' ').map((word) => {
      const one = singularPhrase(word);
      const tests = [inName(forms(word)), `contains(category_text, ${quote(` ${one} `)})`];
      // Longer words may also match the start of a word: "starbuck" finds "Starbucks".
      if (one.length >= 5) tests.push(`contains(name_n, ${quote(` ${one}`)})`);
      const categories = lookupCategory(word);
      if (categories) tests.push(`list_has_any(categories, ${list(categories)})`);
      return `(${tests.join(' OR ')})`;
    });
    const cases = [
      // A listing simply named "Gym" is usually a poor one, so an exact name only leads when it is not a category word.
      !known && `WHEN trim(name_n) IN (${forms(raw).map(quote).join(', ')}) THEN 100`,
      known && `WHEN list_has_any(categories, ${list(known)}) THEN 90`,
      `WHEN contains(category_text || '|', ${quote(` ${phrase} |`)}) THEN 80`,
      !known && `WHEN contains(category_text, ${quote(` ${phrase} `)}) THEN 70`,
      `WHEN ${inName(forms(raw))} THEN 60`,
      `WHEN ${everyWord.join(' AND ')} THEN 50`,
    ].filter(Boolean);
    return `CASE ${cases.join(' ')} ELSE 0 END`;
  }

  // Narrows a result list: every word must appear in the name, type or address, or the whole text is part of a phone number.
  async refineExpression(text) {
    const [{ words }] = await this.rows(`SELECT trim(norm(${quote(text)})) AS words`);
    if (!words) return 'true';
    const haystack = `(name_n || category_text || norm(concat_ws(' ', street, city, region, postcode)))`;
    const tests = words.split(' ').map((word) => `(${[...new Set([word, singularPhrase(word)])].map((w) => `contains(${haystack}, ${quote(w)})`).join(' OR ')})`);
    const digits = /^[\d\s+().-]+$/.test(text) ? text.replace(/\D/g, '').replace(/^0+/, '') : '';
    const phone = digits.length >= 3 ? ` OR contains(array_to_string(phones, ' '), ${quote(digits)})` : '';
    return `((${tests.join(' AND ')})${phone})`;
  }

  // options: query, find, area, box, center, radiusKm, website (any|yes|possible|unknown|no), phone, category, sort, limit, offset
  async search(options) {
    const score = await this.scoreExpression(options.query);
    await this.linkListings(options.area.file);
    const { box, center: { lat, lon } } = options;
    const matches = `WITH located AS (
        SELECT *, 12742 * asin(sqrt(least(1, pow(sin(radians(lat - ${lat}) / 2), 2)
          + cos(radians(lat)) * cos(radians(${lat})) * pow(sin(radians(lon - (${lon})) / 2), 2)))) AS distance
        FROM (${this.withFound(`read_parquet(${sqlPath(this.areaPath(options.area))})`)})
        WHERE lat BETWEEN ${box.south} AND ${box.north} AND lon BETWEEN ${box.west} AND ${box.east}
      ), matches AS (
        SELECT * FROM (SELECT *, ${score} AS score FROM located)
        WHERE score > 0 ${options.radiusKm ? `AND distance <= ${options.radiusKm}` : ''}
      )`;

    // The numbers on the website tabs follow this text; "total" stays the size of the whole search.
    const refine = options.find ? await this.refineExpression(options.find) : 'true';
    const contactFilters = [refine];
    if (options.website && options.website !== 'any') contactFilters.push(`website_status = ${quote(options.website)}`);
    if (options.phone) contactFilters.push('len(phones) > 0');
    const contact = contactFilters.join(' AND ');
    const where = options.category ? `${contact} AND category = ${quote(options.category)}` : contact;
    const order = {
      name: 'name_n, distance',
      distance: 'distance',
      confidence: 'confidence DESC NULLS LAST, distance',
    }[options.sort] || `${options.find ? `contains(name_n, trim(norm(${quote(options.find)}))) DESC, ` : ''}score DESC, confidence DESC NULLS LAST, distance`;

    const [summary] = await this.rows(`${matches}
      SELECT count(*)::INT AS total,
        (count(*) FILTER (${refine}))::INT AS matching,
        (count(*) FILTER (${refine} AND website IS NOT NULL))::INT AS "withWebsite",
        (count(*) FILTER (${refine} AND website_status = 'possible'))::INT AS "possibleWebsite",
        (count(*) FILTER (${refine} AND website_status = 'unknown'))::INT AS "unknownWebsite",
        (count(*) FILTER (${refine} AND website_status = 'no'))::INT AS "noWebsite",
        (count(*) FILTER (${refine} AND len(phones) > 0))::INT AS "withPhone",
        (count(*) FILTER (${where}))::INT AS filtered
      FROM matches`);
    const categories = await this.rows(`${matches}
      SELECT category, count(*)::INT AS count FROM matches WHERE ${contact} AND category IS NOT NULL
      GROUP BY category ORDER BY count DESC, category LIMIT 60`);
    const items = await this.rows(`${matches}
      SELECT ${COLUMNS}, distance
      FROM matches WHERE ${where} ORDER BY ${order}, id LIMIT ${options.limit} OFFSET ${options.offset || 0}`);
    return { ...summary, categories, items };
  }
}
