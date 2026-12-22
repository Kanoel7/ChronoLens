const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { beforeEach, afterEach, test } = require('node:test');

const dist = path.join(__dirname, '..', 'dist-electron', 'electron');
const { ChronoDatabase, formatLocalDate, getDayBounds } = require(path.join(dist, 'db', 'database.js'));

let root;
let db;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'chronolens-sync-test-'));
  const dataDir = path.join(root, 'data');
  process.env.APPDATA = root;
  fs.mkdirSync(path.join(root, 'ChronoLens'));
  fs.writeFileSync(path.join(root, 'ChronoLens', 'bootstrap.json'), JSON.stringify({ dataDir }));
  db = new ChronoDatabase();
});

afterEach(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

test('imports Android day bundles idempotently and filters All / PC / Mobile accurately', () => {
  const today = formatLocalDate(Date.now());
  const { dayStartTs } = getDayBounds(today);

  // Local PC activity: 10:00 - 11:00 VS Code
  db.ingestTrackerTick({
    ts: dayStartTs + 10 * 3_600_000,
    processName: 'Code.exe',
    appName: 'VS Code',
    windowTitle: 'App.tsx',
    url: null,
    isAway: false,
  });
  db.ingestTrackerTick({
    ts: dayStartTs + 10 * 3_600_000 + 10_000,
    processName: 'Code.exe',
    appName: 'VS Code',
    windowTitle: 'App.tsx',
    url: null,
    isAway: false,
  });
  db.createTagBlock({
    startTs: dayStartTs + 10 * 3_600_000,
    endTs: dayStartTs + 11 * 3_600_000,
    tagName: 'Vibe Coding',
    notes: 'Desktop session',
  });

  // Remote Android bundle: 12:00 - 12:45 Telegram
  const androidBundle = {
    version: 1,
    deviceId: 'android-pixel9',
    deviceName: 'Pixel 9',
    platform: 'android',
    date: today,
    exportedAt: new Date().toISOString(),
    activities: [
      {
        track: 'usage',
        startTs: dayStartTs + 12 * 3_600_000,
        endTs: dayStartTs + 12 * 3_600_000 + 45 * 60_000,
        name: 'Active',
        detail: null,
        processName: null,
        color: '#34d399',
        tagName: null,
        source: 'tracker',
        aiConfidence: null,
        isAiUnreviewed: false,
      },
      {
        track: 'app',
        startTs: dayStartTs + 12 * 3_600_000,
        endTs: dayStartTs + 12 * 3_600_000 + 45 * 60_000,
        name: 'Telegram',
        detail: null,
        processName: 'org.telegram.messenger',
        color: '#34d399',
        tagName: null,
        source: 'tracker',
        aiConfidence: null,
        isAiUnreviewed: false,
      },
      {
        track: 'tag',
        startTs: dayStartTs + 12 * 3_600_000,
        endTs: dayStartTs + 12 * 3_600_000 + 45 * 60_000,
        name: 'Communication',
        detail: 'Phone chats',
        processName: null,
        color: '#34d399',
        tagName: 'Communication',
        source: 'ai',
        aiConfidence: 0.9,
        isAiUnreviewed: false,
      },
    ],
  };

  // Import twice -> must be 100% idempotent
  assert.equal(db.importDeviceDayBundle(androidBundle), 3);
  assert.equal(db.importDeviceDayBundle(androidBundle), 3);

  const devices = db.listDevices();
  assert.equal(devices.length, 2);
  assert.ok(devices.some((d) => d.id === 'android-pixel9' && d.platform === 'android'));

  // Device filtering on Timeline
  const allTl = db.getDayTimeline(today, 'all');
  const pcTl = db.getDayTimeline(today, 'pc');
  const mobTl = db.getDayTimeline(today, 'android');

  assert.equal(pcTl.apps.some((a) => a.name === 'VS Code'), true);
  assert.equal(pcTl.apps.some((a) => a.name === 'Telegram'), false);
  assert.equal(mobTl.apps.some((a) => a.name === 'Telegram'), true);
  assert.equal(mobTl.apps.some((a) => a.name === 'VS Code'), false);
  assert.equal(allTl.apps.length, pcTl.apps.length + mobTl.apps.length);

  // Device filtering on Statistics
  const mobStats = db.getTagStatistics({
    fromDate: today,
    toDate: today,
    groupBy: 'day',
    source: 'tag',
    deviceFilter: 'android',
  });
  assert.equal(mobStats.series.length, 1);
  assert.equal(mobStats.series[0].tagName, 'Communication');

  // Device filtering on Search
  const mobSearch = db.searchActivities({ query: '', tracks: ['app'], deviceFilter: 'android' });
  assert.equal(mobSearch.total, 1);
  assert.equal(mobSearch.items[0].name, 'Telegram');

  // Export PC bundles must contain ONLY pc-local data (never echo Android data back as PC!)
  const pcBundles = db.exportLocalDayBundles(7, 'MyWindowsPC');
  assert.equal(pcBundles.length, 1);
  assert.equal(pcBundles[0].deviceId, 'pc-local');
  assert.equal(pcBundles[0].activities.some((a) => a.name === 'Telegram'), false);
  assert.equal(pcBundles[0].activities.some((a) => a.name === 'VS Code'), true);
});
