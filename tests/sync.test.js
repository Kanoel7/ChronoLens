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

test('re-tagging an AI block promotes source to manual, records ai_correction, and prioritizes relevant corrections', () => {
  const today = formatLocalDate(Date.now());
  const { dayStartTs } = getDayBounds(today);

  // Tracked activity: Chrome watching YouTube tutorial -> AI mistakenly tagged Entertainment
  db.ingestTrackerTick({
    ts: dayStartTs + 14 * 3_600_000,
    processName: 'chrome.exe',
    appName: 'Google Chrome',
    windowTitle: 'Unreal Engine 5 C++ Tutorial - YouTube',
    url: 'https://youtube.com/watch?v=123',
    isAway: false,
  });
  db.ingestTrackerTick({
    ts: dayStartTs + 14 * 3_600_000 + 10_000,
    processName: 'chrome.exe',
    appName: 'Google Chrome',
    windowTitle: 'Unreal Engine 5 C++ Tutorial - YouTube',
    url: 'https://youtube.com/watch?v=123',
    isAway: false,
  });

  const aiBlock = db.createTagBlock({
    startTs: dayStartTs + 14 * 3_600_000,
    endTs: dayStartTs + 15 * 3_600_000,
    tagName: 'Entertainment',
    notes: 'YouTube video',
    source: 'ai',
    aiConfidence: 0.88,
    isAiUnreviewed: true,
  });
  assert.equal(aiBlock.source, 'ai');

  // User manually corrects it to "Unreal Engine 5"
  db.updateTagBlock(aiBlock.id, { tagName: 'Unreal Engine 5', notes: 'UE5 study' });

  // 1. Block must now be promoted to 'manual' and confirmed
  const tl = db.getDayTimeline(today);
  const updated = tl.tags.find((t) => t.id === aiBlock.id);
  assert.equal(updated.source, 'manual');
  assert.equal(updated.isAiUnreviewed, false);
  assert.equal(updated.name, 'Unreal Engine 5');

  // 2. Historical few-shot examples must now include "Unreal Engine 5"
  const examples = db.getHistoricalTagExamples(20);
  assert.ok(examples.some((ex) => ex.tag === 'Unreal Engine 5' && ex.apps.includes('Google Chrome')));

  // 3. Relevant AI corrections must contain Entertainment -> Unreal Engine 5 for Google Chrome
  const corrs = db.getRelevantAiCorrections(['Google Chrome'], 10);
  assert.equal(corrs.length, 1);
  assert.equal(corrs[0].wrongTag, 'Entertainment');
  assert.equal(corrs[0].correctTag, 'Unreal Engine 5');
  assert.ok(corrs[0].apps.includes('Google Chrome'));

  // 4. TagsRulesBundle export includes corrections for sync with Android
  const exported = db.exportTagsRulesBundle();
  assert.equal(exported.corrections.length, 1);
});
