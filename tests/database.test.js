// Runs against the compiled main-process code with synthetic data only: npm test
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { beforeEach, afterEach, test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');

const dist = path.join(__dirname, '..', 'dist-electron', 'electron');
const { ChronoDatabase, getDayBounds } = require(path.join(dist, 'db', 'database.js'));
const { exportActivities } = require(path.join(dist, 'services', 'exportService.js'));
const { BackupService } = require(path.join(dist, 'services', 'backupService.js'));

const DAY = 86_400_000;
let root;
let dataDir;
let db;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'chronolens-test-'));
  dataDir = path.join(root, 'data');
  process.env.APPDATA = root;
  fs.mkdirSync(path.join(root, 'ChronoLens'));
  fs.writeFileSync(path.join(root, 'ChronoLens', 'bootstrap.json'), JSON.stringify({ dataDir }));
  db = new ChronoDatabase();
});

afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const tick = (ts, over = {}) =>
  db.ingestTrackerTick({ ts, processName: 'a.exe', appName: 'A', windowTitle: 'one', url: null, isAway: false, ...over });
const noon = (date) => getDayBounds(date).dayStartTs + DAY / 2;
const span = (it) => [it.startTs, it.endTs];

test('contiguous ticks form one interval and a switch leaves no gap', () => {
  const t = noon('2026-03-10');
  for (let i = 0; i <= 5; i++) tick(t + i * 1000);
  for (let i = 6; i <= 9; i++) tick(t + i * 1000, { windowTitle: 'two' });
  const day = db.getDayTimeline('2026-03-10');
  assert.deepEqual(day.apps.map(span), [[t, t + 6000], [t + 6000, t + 9000]]);
  assert.deepEqual(day.usage.map(span), [[t, t + 9000]]);
});

test('sleep, away and a clock moved back start new intervals', () => {
  const t = noon('2026-03-10');
  tick(t);
  tick(t + 1000);
  tick(t + 60_000); // sleep
  tick(t + 61_000, { isAway: true });
  tick(t + 62_000);
  tick(t - 600_000); // clock moved back
  const day = db.getDayTimeline('2026-03-10');
  assert.equal(day.apps.length, 4);
  assert.equal(day.usage.filter((u) => u.name === 'Away').length, 1);
  assert.ok([...day.apps, ...day.usage].every((x) => x.endTs > x.startTs));
});

test('unflushed ticks survive close and reopen', () => {
  const t = noon('2026-03-10');
  for (let i = 0; i <= 4; i++) tick(t + i * 1000);
  db.close();
  db.open();
  assert.deepEqual(db.getDayTimeline('2026-03-10').apps.map(span), [[t, t + 4000]]);
});

test('intervals longer than a day appear on every day they cover', () => {
  const start = noon('2026-03-10');
  db.createTagBlock({ startTs: start, endTs: start + 5 * DAY, tagName: 'Trip' });
  for (const d of ['2026-03-10', '2026-03-12', '2026-03-15']) {
    assert.equal(db.getDayTimeline(d).tags.length, 1, d);
    assert.equal(db.searchActivities({ query: '', tracks: ['tag'], fromDate: d, toDate: d }).total, 1, d);
  }
  assert.equal(db.getDayTimeline('2026-03-16').tags.length, 0);
  const s = db.getTagStatistics({ fromDate: '2026-03-12', toDate: '2026-03-13', groupBy: 'day' });
  assert.deepEqual(s.series[0].values, [24, 24]);
});

test('tag names and search ignore case in Cyrillic; LIKE wildcards are literal', () => {
  const work = db.ensureTag('Работа');
  assert.equal(db.ensureTag('работа').id, work.id);
  const t = noon('2026-03-10');
  db.createTagBlock({ startTs: t, endTs: t + 1000, tagName: 'Работа', notes: '100% done' });
  db.createTagBlock({ startTs: t, endTs: t + 1000, tagName: 'Other', notes: '100 done' });
  const find = (query) => db.searchActivities({ query, tracks: ['tag'] }).total;
  assert.equal(find('работа'), 1);
  assert.equal(find('РАБОТА'), 1);
  assert.equal(find('100%'), 1);
  assert.equal(find('_'), 0);
});

test('invalid tag blocks and duplicate renames are rejected', () => {
  assert.throws(() => db.createTagBlock({ startTs: 10, endTs: 10, tagName: 'X' }));
  const a = db.ensureTag('Alpha');
  db.ensureTag('Beta');
  assert.throws(() => db.updateTag(a.id, { name: 'beta' }), /already exists/);
  assert.equal(db.updateTag(a.id, { name: 'ALPHA' }).name, 'ALPHA');
  const b = db.createTagBlock({ startTs: 1000, endTs: 5000, tagName: 'Beta' });
  assert.throws(() => db.updateTagBlock(b.id, { startTs: 6000 }));
});

test('secrets are encrypted at rest and legacy plaintext is upgraded', () => {
  db.setSecret('aiApiKey', 'sk-legacy');
  const codec = {
    encode: (s) => 'enc:' + Buffer.from(s).toString('hex'),
    decode: (s) => Buffer.from(s.slice(4), 'hex').toString(),
    isEncoded: (s) => s.startsWith('enc:'),
  };
  db.setSecretCodec(codec);
  assert.ok(db.getSetting('aiApiKey').startsWith('enc:'));
  assert.equal(db.getSecret('aiApiKey'), 'sk-legacy');
});

test('export writes every row and neutralizes spreadsheet formulas', async () => {
  const t = noon('2026-03-10');
  for (let i = 0; i < 1203; i++) tick(t + i * 1000, { windowTitle: i === 0 ? '=HYPERLINK("x")' : `w${i}` });
  const csv = path.join(root, 'out.csv');
  const json = path.join(root, 'out.json');
  await exportActivities(db, { query: '', tracks: ['app'] }, 'csv', csv);
  await exportActivities(db, { query: '', tracks: ['app'] }, 'json', json);
  const lines = fs.readFileSync(csv, 'utf8').split('\n');
  assert.equal(lines.length, 1204);
  assert.ok(lines.at(-1).includes(`"'=HYPERLINK(""x"")"`));
  const rows = JSON.parse(fs.readFileSync(json, 'utf8'));
  assert.equal(new Set(rows.map((r) => r.id)).size, 1203);

  const pages = [...db.searchPages({ query: '', tracks: ['app'] }, 100)];
  assert.equal(new Set(pages.flat().map((r) => r.id)).size, 1203);
});

test('moving to a folder that already has a database keeps that database', () => {
  const target = path.join(root, 'target');
  fs.mkdirSync(target);
  const other = new DatabaseSync(path.join(target, 'chronolens.db'));
  other.exec('CREATE TABLE precious (x); INSERT INTO precious VALUES (42);');
  other.close();
  db.ensureTag('Moved');
  assert.deepEqual(db.moveDataDir(target), { ok: true });
  assert.equal(db.listTags()[0].name, 'Moved');
  const aside = fs.readdirSync(target).find((f) => f.startsWith('replaced-') && f.endsWith('.db'));
  const kept = new DatabaseSync(path.join(target, aside), { readOnly: true });
  assert.equal(kept.prepare('SELECT x FROM precious').get().x, 42);
  kept.close();
});

test('backup and restore round-trip; a corrupt or unknown file changes nothing', async () => {
  const backups = new BackupService(db);
  db.ensureTag('Before');
  const made = await backups.createBackup('manual');
  assert.ok(made.ok, made.error);
  db.ensureTag('After');

  const corrupt = path.join(path.dirname(made.backup.path), 'chronolens-manual-corrupt.db');
  fs.writeFileSync(corrupt, 'not a database');
  assert.equal((await backups.restoreBackup(corrupt)).ok, false);
  assert.equal((await backups.restoreBackup(path.join(root, 'nope.db'))).ok, false);
  assert.equal(db.listTags().length, 2);

  const t = noon('2026-03-10');
  tick(t);
  tick(t + 1000);
  const restored = await backups.restoreBackup(made.backup.path);
  assert.ok(restored.ok, restored.error);
  assert.deepEqual(db.listTags().map((x) => x.name), ['Before']);
  tick(t + 2000); // must open a new interval, not touch ids of the replaced database
  assert.deepEqual(db.getDayTimeline('2026-03-10').apps.map(span), [[t + 2000, t + 3000]]);
  assert.equal(backups.listBackups().filter((b) => b.filename.includes('pre-restore')).length, 1);
});
