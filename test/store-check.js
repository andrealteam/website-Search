// Used by the tests and by "npm run check-mongo": what every kind of storage must do. Expects an empty store.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

export async function checkStore(store, dir) {
  await store.saveLead({ id: 'a', status: 'Called', note: '', updated: '2026-01-01' });
  await store.saveLead({ id: 'b', status: 'Called', note: 'x', updated: '2026-01-02' });
  await store.saveLead({ id: 'a', status: 'Interested', note: '', updated: '2026-01-03' });
  assert.deepEqual((await store.leads()).map((l) => [l.id, l.status]), [['a', 'Interested'], ['b', 'Called']]);
  assert.deepEqual((await store.leads(['b', 'zz'])).map((l) => l.id), ['b']);
  await store.deleteLead('a');
  assert.equal(await store.countLeads(), 1);

  await store.saveWebsite({ id: 'a', url: 'https://a.example/', level: 'manual', checked: '2026-01-01T00:00:00.000Z' });
  await store.saveWebsite({ id: 'b', url: '', level: 'none', checked: '2026-02-01T00:00:00.000Z' });
  assert.equal((await store.websites()).length, 2);
  assert.deepEqual((await store.websites('2026-01-15T00:00:00.000Z')).map((s) => s.id), ['b']);

  await store.saveSearch('k', { q: 'gym', at: '2026-01-01' });
  assert.deepEqual(await store.recentSearches(), [{ q: 'gym', at: '2026-01-01' }]);
  assert.equal(await store.usage('2026-01'), 0);
  assert.equal(await store.addUsage('2026-01'), 1);
  assert.equal(await store.addUsage('2026-01'), 2);

  assert.equal(await store.countLogin('visitor'), 1);
  assert.equal(await store.countLogin('visitor'), 2);
  await store.clearLogins('visitor');
  assert.equal(await store.countLogin('visitor'), 1);

  if (!store.putArea) return;
  // Larger than one GridFS chunk, so that splitting and joining are tried too.
  const content = Buffer.alloc(700000, 'business');
  const [source, copy] = [path.join(dir, 'area.parquet'), path.join(dir, 'copy.parquet')];
  fs.writeFileSync(source, content);
  const area = { file: 'area.parquet', box: { south: 1, north: 2, west: 3, east: 4 }, release: 'r1', created: 1, size: content.length };
  await store.putArea(area, source);
  assert.deepEqual(await store.areas(), [area]);
  await store.getArea(area.file, copy);
  assert.ok(fs.readFileSync(copy).equals(content));
  await store.dropArea(area.file);
  assert.deepEqual(await store.areas(), []);
  await assert.rejects(store.getArea(area.file, copy));
}
