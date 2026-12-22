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

test('exports recent PC bundles newest-first with coalescing and full multi-year historical archives without overlap', () => {
  const now = new Date();
  const today = formatLocalDate(now.getTime());
  const yesterday = formatLocalDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime());
  const cutoffDate = formatLocalDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29).getTime());
  const { dayStartTs: todayStart } = getDayBounds(today);
  const { dayStartTs: yestStart } = getDayBounds(yesterday);
  const { dayStartTs: cutoffTs } = getDayBounds(cutoffDate);

  // Seed today + yesterday + historical days across 2 years prior
  const rawDb = db.getRawDb();
  const insert = rawDb.prepare(
    `INSERT INTO activities (device_id, track, start_ts, end_ts, name, detail, process_name, color, source)
     VALUES ('pc-local', ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  // Today: rapid consecutive VS Code ticks 5s apart -> must coalesce into 1 interval
  insert.run('app', todayStart + 10 * 3_600_000, todayStart + 10 * 3_600_000 + 20_000, 'VS Code', 'a.ts', 'Code.exe', '#3b82f6', 'tracker');
  insert.run('app', todayStart + 10 * 3_600_000 + 25_000, todayStart + 10 * 3_600_000 + 90_000, 'VS Code', 'b.ts', 'Code.exe', '#3b82f6', 'tracker');
  // Yesterday: Chrome
  insert.run('app', yestStart + 11 * 3_600_000, yestStart + 11 * 3_600_000 + 600_000, 'Chrome', 'Docs', 'chrome.exe', '#f59e0b', 'tracker');

  // Historical: 60 days before cutoff + previous calendar year
  const hist1Start = cutoffTs - 60 * 86_400_000 + 14 * 3_600_000;
  insert.run('usage', hist1Start, hist1Start + 3_600_000, 'Active', null, null, '#22c55e', 'tracker');
  insert.run('app', hist1Start, hist1Start + 2_400_000, 'Unreal Engine', null, 'UE.exe', '#60a5fa', 'tracker');
  insert.run('tag', hist1Start, hist1Start + 3_600_000, 'Unreal Engine 5', null, null, '#60a5fa', 'manual');

  const prevYear = now.getFullYear() - 1;
  const histPrevYr = new Date(prevYear, 5, 15, 10, 0, 0, 0).getTime();
  insert.run('usage', histPrevYr, histPrevYr + 1_800_000, 'Active', null, null, '#22c55e', 'manictime');
  insert.run('app', histPrevYr, histPrevYr + 1_800_000, 'Rider', null, 'rider.exe', '#818cf8', 'manictime');
  insert.run('tag', histPrevYr, histPrevYr + 1_800_000, 'Job', null, null, '#38bdf8', 'manictime');

  // 1. Recent day bundles MUST be newest-first (today first!) and coalesced
  const recentBundles = db.exportLocalDayBundles(30, 'TestPC');
  assert.equal(recentBundles.length, 2);
  assert.equal(recentBundles[0].date, today);
  assert.equal(recentBundles[1].date, yesterday);
  const todayApps = recentBundles[0].activities.filter((a) => a.track === 'app');
  assert.equal(todayApps.length, 1);
  assert.equal(todayApps[0].endTs - todayApps[0].startTs, 90_000);

  // 2. Yearly archives MUST cover all history strictly before cutoffTs (newest year first)
  const archives = db.exportLocalYearlyArchives(cutoffDate, 'TestPC');
  assert.ok(archives.length >= 1);
  assert.ok(archives.some((a) => a.year === String(prevYear)));
  for (const arch of archives) {
    assert.equal(arch.version, 2);
    assert.equal(arch.kind, 'archive');
    assert.ok(arch.toTs <= cutoffTs, 'Archive must never overlap recent 30d window');
    assert.ok(arch.rows.length > 0);
  }
  const prevYearArch = archives.find((a) => a.year === String(prevYear));
  assert.ok(prevYearArch.rows.some((r) => r[0] === 2 && r[3] === 'Job')); // tag preserved
  assert.ok(prevYearArch.rows.some((r) => r[0] === 1 && r[3] === 'Rider')); // hourly app preserved
});

test('Desktop Statistics and Insights auto-fallback to Applications when Mobile has 0 tag blocks, and dedupes overlapping Active usage', () => {
  const today = formatLocalDate(Date.now());
  const { dayStartTs } = getDayBounds(today);

  // PC active 10:00 - 11:00
  const rawDb = db.getRawDb();
  rawDb.prepare(
    `INSERT INTO activities (device_id, track, start_ts, end_ts, name, color, source)
     VALUES ('pc-local', 'usage', ?, ?, 'Active', '#22c55e', 'tracker')`
  ).run(dayStartTs + 10 * 3_600_000, dayStartTs + 11 * 3_600_000);

  // Android active 10:30 - 11:30 (overlaps 30 min with PC -> union should be 1.5h, NOT 2.0h!)
  // AND Android has 0 tag blocks — ONLY app & usage intervals!
  const androidUntagged = {
    version: 1,
    deviceId: 'android-untagged',
    deviceName: 'Xiaomi',
    platform: 'android',
    date: today,
    exportedAt: new Date().toISOString(),
    activities: [
      {
        track: 'usage',
        startTs: dayStartTs + 10 * 3_600_000 + 30 * 60_000,
        endTs: dayStartTs + 11 * 3_600_000 + 30 * 60_000,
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
        startTs: dayStartTs + 10 * 3_600_000 + 30 * 60_000,
        endTs: dayStartTs + 11 * 3_600_000 + 30 * 60_000,
        name: 'YouTube',
        detail: null,
        processName: 'com.google.android.youtube',
        color: '#ef4444',
        tagName: null,
        source: 'tracker',
        aiConfidence: null,
        isAiUnreviewed: false,
      },
    ],
  };
  db.importDeviceDayBundle(androidUntagged);

  // Statistics in default 'tag' mode for Mobile MUST auto-fallback to 'app' instead of returning empty!
  const mobStats = db.getTagStatistics({
    fromDate: today,
    toDate: today,
    groupBy: 'day',
    source: 'tag',
    deviceFilter: 'android',
  });
  assert.equal(mobStats.effectiveSource, 'app');
  assert.equal(mobStats.series.length, 1);
  assert.equal(mobStats.series[0].tagName, 'YouTube');
  assert.equal(mobStats.series[0].totalHours, 1);

  // Insights in default 'tag' mode for Mobile MUST auto-fallback to 'app' and show YouTube!
  const mobInsights = db.getInsights(7, 'tag', 'android');
  assert.equal(mobInsights.effectiveSource, 'app');
  assert.equal(mobInsights.tagDistribution.length, 1);
  assert.equal(mobInsights.tagDistribution[0].name, 'YouTube');

  // Combined All-devices Insights must merge overlapping PC + Android Active time (1.5h, not 2.0h!)
  const allInsights = db.getInsights(7, 'app', 'all');
  assert.equal(allInsights.totalActiveHours, 1.5);

  // Importing a remote Android yearly archive must be idempotent
  const prevYear = new Date().getFullYear() - 1;
  const aFrom = new Date(prevYear, 0, 1, 0, 0, 0, 0).getTime();
  const aTo = new Date(prevYear + 1, 0, 1, 0, 0, 0, 0).getTime();
  const archBundle = {
    version: 2,
    kind: 'archive',
    deviceId: 'android-untagged',
    deviceName: 'Xiaomi',
    platform: 'android',
    year: String(prevYear),
    fromDate: `${prevYear}-01-01`,
    toDate: `${prevYear}-12-31`,
    fromTs: aFrom,
    toTs: aTo,
    exportedAt: new Date().toISOString(),
    rows: [
      [1, aFrom + 3_600_000, aFrom + 7_200_000, 'Telegram', '#38bdf8', null, 0],
      [0, aFrom + 3_600_000, aFrom + 7_200_000, 'Active', '#22c55e', null, 0],
    ],
  };
  assert.equal(db.importDeviceArchiveBundle(archBundle), 2);
  assert.equal(db.importDeviceArchiveBundle(archBundle), 2);
  const archSearch = db.searchActivities({ query: 'Telegram', tracks: ['app'], deviceFilter: 'android' });
  assert.equal(archSearch.total, 1);
});

test('selective PC cloud restore supports safe fill-missing and overwrite modes while normal sync protects pc-local', () => {
  const now = new Date();
  const today = formatLocalDate(now.getTime());
  const yesterday = formatLocalDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime());
  const { dayStartTs: todayStart } = getDayBounds(today);
  const { dayStartTs: yestStart } = getDayBounds(yesterday);
  const prevYear = now.getFullYear() - 1;
  const jan10Start = new Date(prevYear, 0, 10, 10, 0, 0, 0).getTime();
  const feb15Start = new Date(prevYear, 1, 15, 14, 0, 0, 0).getTime();
  const yrFrom = new Date(prevYear, 0, 1, 0, 0, 0, 0).getTime();
  const yrTo = new Date(prevYear + 1, 0, 1, 0, 0, 0, 0).getTime();

  // Seed ONLY today and Feb 15 of prevYear locally on this PC (yesterday and Jan 10 are missing!)
  const rawDb = db.getRawDb();
  const ins = rawDb.prepare(
    `INSERT INTO activities (device_id, track, start_ts, end_ts, name, color, source)
     VALUES ('pc-local', ?, ?, ?, ?, ?, ?)`
  );
  ins.run('app', todayStart + 9 * 3_600_000, todayStart + 10 * 3_600_000, 'Local Today App', '#3b82f6', 'tracker');
  ins.run('app', feb15Start, feb15Start + 3_600_000, 'Local Feb15 App', '#3b82f6', 'tracker');

  // Coverage check before restore
  const covBefore = db.getLocalDeviceCoverage('pc-local', [today, yesterday], [String(prevYear), String(prevYear - 1)]);
  assert.equal(covBefore.totalRows, 2);
  assert.deepEqual(covBefore.existingDates, [today]);
  assert.deepEqual(covBefore.existingYears, [String(prevYear)]);

  const cloudTodayBundle = {
    version: 1,
    deviceId: 'pc-local',
    deviceName: 'My Old PC',
    platform: 'windows',
    date: today,
    exportedAt: new Date().toISOString(),
    activities: [
      {
        track: 'app',
        startTs: todayStart + 11 * 3_600_000,
        endTs: todayStart + 12 * 3_600_000,
        name: 'Cloud Today App',
        detail: null,
        processName: 'cloud.exe',
        color: '#22c55e',
        tagName: null,
        source: 'tracker',
        aiConfidence: null,
        isAiUnreviewed: false,
      },
    ],
  };

  const cloudYestBundle = {
    ...cloudTodayBundle,
    date: yesterday,
    activities: [
      {
        ...cloudTodayBundle.activities[0],
        startTs: yestStart + 11 * 3_600_000,
        endTs: yestStart + 12 * 3_600_000,
        name: 'Cloud Yesterday App',
      },
    ],
  };

  const cloudArchive = {
    version: 2,
    kind: 'archive',
    deviceId: 'pc-local',
    deviceName: 'My Old PC',
    platform: 'windows',
    year: String(prevYear),
    fromDate: `${prevYear}-01-01`,
    toDate: `${prevYear}-12-31`,
    fromTs: yrFrom,
    toTs: yrTo,
    exportedAt: new Date().toISOString(),
    rows: [
      [1, jan10Start, jan10Start + 3_600_000, 'Cloud Jan10 App', '#818cf8', null, 0],
      [1, feb15Start, feb15Start + 3_600_000, 'Cloud Feb15 App', '#818cf8', null, 0],
    ],
  };

  // 1. Default normal sync MUST still ignore pc-local!
  assert.equal(db.importDeviceDayBundle(cloudYestBundle), 0);
  assert.equal(db.importDeviceArchiveBundle(cloudArchive), 0);

  // 2. Safe fill-missing restore: restores missing yesterday & Jan 10, keeps local today & Feb 15 untouched!
  assert.equal(db.importDeviceDayBundle(cloudTodayBundle, { allowLocalPc: true, mode: 'fill-missing' }), 0);
  assert.equal(db.importDeviceDayBundle(cloudYestBundle, { allowLocalPc: true, mode: 'fill-missing' }), 1);
  assert.equal(db.importDeviceArchiveBundle(cloudArchive, { allowLocalPc: true, mode: 'fill-missing' }), 1);

  assert.equal(db.getDayTimeline(today, 'pc').apps[0].name, 'Local Today App');
  assert.equal(db.getDayTimeline(yesterday, 'pc').apps[0].name, 'Cloud Yesterday App');
  assert.equal(db.getDayTimeline(`${prevYear}-01-10`, 'pc').apps[0].name, 'Cloud Jan10 App');
  assert.equal(db.getDayTimeline(`${prevYear}-02-15`, 'pc').apps[0].name, 'Local Feb15 App');

  // 3. Overwrite restore: replaces local today with cloud today
  assert.equal(db.importDeviceDayBundle(cloudTodayBundle, { allowLocalPc: true, mode: 'overwrite' }), 1);
  assert.equal(db.getDayTimeline(today, 'pc').apps[0].name, 'Cloud Today App');
});
