// Everything the app remembers: leads, websites it found or you confirmed, and recent searches.
// With MONGODB_URI set it is kept in MongoDB, otherwise in JSON files under data/.
import dns from 'node:dns';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

const RECENT = 8;
const LOGIN_WINDOW = 15 * 60; // seconds

class FileStore {
  constructor(dataDir) {
    this.dir = dataDir;
    this.label = 'Files on this computer';
    this.logins = new Map();
    fs.mkdirSync(dataDir, { recursive: true });
    // A damaged file should stop the app rather than be silently replaced with an empty one.
    const read = (name) => (fs.existsSync(this.file(name)) ? JSON.parse(fs.readFileSync(this.file(name), 'utf8')) : {});
    this.data = { leads: read('leads'), websites: read('websites'), searches: read('searches'), usage: read('usage') };
  }

  file(name) {
    return path.join(this.dir, `${name}.json`);
  }

  write(name) {
    const temp = this.file(name) + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(this.data[name], null, 1));
    fs.renameSync(temp, this.file(name));
  }

  async leads(ids) {
    const all = Object.entries(this.data.leads).map(([id, lead]) => ({ id, ...lead }));
    return ids ? all.filter((l) => ids.includes(l.id)) : all.sort((a, b) => (b.updated > a.updated ? 1 : -1));
  }

  async countLeads() {
    return Object.keys(this.data.leads).length;
  }

  async saveLead({ id, ...lead }) {
    this.data.leads[id] = lead;
    this.write('leads');
  }

  async deleteLead(id) {
    delete this.data.leads[id];
    this.write('leads');
  }

  // since: only what was checked from that time on.
  async websites(since = '') {
    return Object.entries(this.data.websites).map(([id, site]) => ({ id, ...site })).filter((s) => !since || s.checked >= since);
  }

  async saveWebsite({ id, ...site }) {
    this.data.websites[id] = site;
    this.write('websites');
  }

  async recentSearches() {
    return Object.values(this.data.searches).sort((a, b) => (b.at > a.at ? 1 : -1)).slice(0, RECENT);
  }

  async saveSearch(key, search) {
    this.data.searches[key] = search;
    const newest = Object.entries(this.data.searches).sort(([, a], [, b]) => (b.at > a.at ? 1 : -1)).slice(0, 50);
    this.data.searches = Object.fromEntries(newest);
    this.write('searches');
  }

  async usage(month) {
    return this.data.usage[month] || 0;
  }

  async addUsage(month) {
    this.data.usage[month] = (this.data.usage[month] || 0) + 1;
    this.write('usage');
    return this.data.usage[month];
  }

  // Attempts to sign in by one visitor within the time window, including this one.
  async countLogin(key) {
    const known = this.logins.get(key);
    const entry = known && Date.now() - known.at < LOGIN_WINDOW * 1000 ? known : { at: Date.now(), count: 0 };
    entry.count += 1;
    this.logins.set(key, entry);
    return entry.count;
  }

  async clearLogins(key) {
    this.logins.delete(key);
  }

  async close() {}
}

const withId = ({ _id, ...rest }) => ({ id: _id, ...rest });

class MongoStore {
  constructor(client, database, GridFSBucket) {
    this.client = client;
    this.db = client.db(database); // By default the database named in the connection string.
    // Without a name in the address the driver would use "test".
    if (!database && this.db.databaseName === 'test') this.db = client.db('business_finder');
    this.label = `MongoDB (${this.db.databaseName})`;
    this.files = new GridFSBucket(this.db, { bucketName: 'areas' });
  }

  async prepare() {
    await this.db.command({ ping: 1 });
    await this.db.collection('leads').createIndex({ updated: -1 });
    await this.db.collection('searches').createIndex({ at: -1 });
    await this.db.collection('websites').createIndex({ checked: 1 });
    await this.db.collection('logins').createIndex({ at: 1 }, { expireAfterSeconds: LOGIN_WINDOW });
  }

  // First connection: bring along what was saved in files before.
  async importFrom(files) {
    const imported = {};
    const month = new Date().toISOString().slice(0, 7);
    const used = await files.usage(month);
    if (used) await this.db.collection('usage').updateOne({ _id: month }, { $max: { count: used } }, { upsert: true });
    for (const [name, items] of [['leads', await files.leads()], ['websites', await files.websites()]]) {
      if (!items.length || await this.db.collection(name).findOne()) continue;
      await this.db.collection(name).insertMany(items.map(({ id, ...rest }) => ({ _id: id, ...rest })));
      imported[name] = items.length;
    }
    return imported;
  }

  async leads(ids) {
    const filter = ids ? { _id: { $in: ids } } : {};
    return (await this.db.collection('leads').find(filter).sort({ updated: -1 }).toArray()).map(withId);
  }

  async countLeads() {
    return this.db.collection('leads').countDocuments();
  }

  async saveLead({ id, ...lead }) {
    await this.db.collection('leads').replaceOne({ _id: id }, lead, { upsert: true });
  }

  async deleteLead(id) {
    await this.db.collection('leads').deleteOne({ _id: id });
  }

  async websites(since) {
    return (await this.db.collection('websites').find(since ? { checked: { $gte: since } } : {}).toArray()).map(withId);
  }

  async saveWebsite({ id, ...site }) {
    await this.db.collection('websites').replaceOne({ _id: id }, site, { upsert: true });
  }

  async recentSearches() {
    return this.db.collection('searches').find({}, { projection: { _id: 0 } }).sort({ at: -1 }).limit(RECENT).toArray();
  }

  async saveSearch(key, search) {
    await this.db.collection('searches').replaceOne({ _id: key }, search, { upsert: true });
  }

  async usage(month) {
    return (await this.db.collection('usage').findOne({ _id: month }))?.count || 0;
  }

  async addUsage(month) {
    const { count } = await this.db.collection('usage').findOneAndUpdate({ _id: month }, { $inc: { count: 1 } }, { upsert: true, returnDocument: 'after' });
    return count;
  }

  async countLogin(key) {
    const { count } = await this.db.collection('logins').findOneAndUpdate({ _id: key }, { $inc: { count: 1 }, $setOnInsert: { at: new Date() } }, { upsert: true, returnDocument: 'after' });
    return count;
  }

  async clearLogins(key) {
    await this.db.collection('logins').deleteOne({ _id: key });
  }

  // Downloaded areas, shared between copies of the app that have no lasting disk of their own (Vercel).
  async areas() {
    const files = await this.files.find().sort({ 'metadata.created': 1 }).toArray();
    return files.map((f) => ({ file: f.filename, ...f.metadata }));
  }

  async putArea({ file, ...metadata }, source) {
    await pipeline(fs.createReadStream(source), this.files.openUploadStream(file, { metadata }));
  }

  async getArea(file, target) {
    await pipeline(this.files.openDownloadStreamByName(file), fs.createWriteStream(target));
  }

  async dropArea(file) {
    for (const { _id } of await this.files.find({ filename: file }).toArray()) await this.files.delete(_id);
  }

  async close() {
    await this.client.close();
  }
}

export async function openStore({ dataDir, mongoUri, database }) {
  const files = new FileStore(dataDir);
  if (!mongoUri) return files;
  const { GridFSBucket, MongoClient } = await import('mongodb');
  const client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 10000, maxPoolSize: 10, appName: 'business-finder' });
  const store = new MongoStore(client, database, GridFSBucket);
  try {
    await client.connect().catch((error) => {
      // On some Windows computers Node.js asks a DNS server on the computer itself, where there is none.
      if (error.syscall !== 'querySrv' || error.code !== 'ECONNREFUSED') throw error;
      dns.setServers(['8.8.8.8', '1.1.1.1']);
      return client.connect();
    });
    await store.prepare();
    const imported = await store.importFrom(files);
    for (const [name, number] of Object.entries(imported)) console.log(`Copied ${number} saved ${name} from files to MongoDB.`);
  } catch (error) {
    await client.close().catch(() => {});
    throw error;
  }
  return store;
}
