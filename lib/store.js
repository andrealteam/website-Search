// Everything the app remembers: leads, websites it found or you confirmed, and recent searches.
// With MONGODB_URI set it is kept in MongoDB, otherwise in JSON files under data/.
import fs from 'node:fs';
import path from 'node:path';

const RECENT = 8;

class FileStore {
  constructor(dataDir) {
    this.dir = dataDir;
    this.label = 'Files on this computer';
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

  async websites() {
    return Object.entries(this.data.websites).map(([id, site]) => ({ id, ...site }));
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

  async close() {}
}

const withId = ({ _id, ...rest }) => ({ id: _id, ...rest });

class MongoStore {
  constructor(client) {
    this.client = client;
    this.db = client.db(); // The database named in the connection string.
    this.label = `MongoDB (${this.db.databaseName})`;
  }

  async prepare() {
    await this.db.command({ ping: 1 });
    await this.db.collection('leads').createIndex({ updated: -1 });
    await this.db.collection('searches').createIndex({ at: -1 });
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

  async websites() {
    return (await this.db.collection('websites').find().toArray()).map(withId);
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

  async close() {
    await this.client.close();
  }
}

export async function openStore({ dataDir, mongoUri }) {
  const files = new FileStore(dataDir);
  if (!mongoUri) return files;
  const { MongoClient } = await import('mongodb');
  // Without a database name in the address the driver would use "test".
  const client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 10000, appName: 'business-finder' });
  const store = new MongoStore(client);
  if (store.db.databaseName === 'test') {
    store.db = client.db('business_finder');
    store.label = 'MongoDB (business_finder)';
  }
  try {
    await client.connect();
    await store.prepare();
    const imported = await store.importFrom(files);
    for (const [name, number] of Object.entries(imported)) console.log(`Copied ${number} saved ${name} from files to MongoDB.`);
  } catch (error) {
    await client.close().catch(() => {});
    throw error;
  }
  return store;
}
