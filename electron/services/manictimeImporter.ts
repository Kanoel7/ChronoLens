import fs from 'fs';
import { ManicTimeImportProgress, ManicTimeImportResult } from '../../shared/types';
import { ChronoDatabase, hashColor } from '../db/database';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (location: string, options?: { readOnly?: boolean }) => {
    prepare(sql: string): {
      get(...params: unknown[]): Record<string, unknown> | undefined;
      all(...params: unknown[]): Record<string, unknown>[];
    };
    close(): void;
  };
};

function parseMtUtc(str: unknown): number {
  if (!str || typeof str !== 'string') return 0;
  // Format: "2026-12-08 23:24:52"
  const iso = str.includes('T') ? str : str.replace(' ', 'T') + 'Z';
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
}

function normalizeMtColor(raw: unknown, fallbackSeed: string): string {
  if (typeof raw === 'string') {
    const clean = raw.trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{6}$/.test(clean)) {
      return `#${clean}`;
    }
    if (/^[0-9a-fA-F]{8}$/.test(clean)) {
      // ARGB -> RGB
      return `#${clean.slice(2)}`;
    }
  }
  return hashColor(fallbackSeed);
}

function extractProcessFromKey(key: unknown): string | null {
  if (typeof key !== 'string' || !key) return null;
  const first = key.split(';')[0]?.trim();
  return first || null;
}

const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

export async function importFromManicTime(
  chronoDb: ChronoDatabase,
  manicTimeDbPath: string,
  onProgress?: (p: ManicTimeImportProgress) => void
): Promise<ManicTimeImportResult> {
  const startedAt = Date.now();
  let tagsImported = 0;
  let usageImported = 0;
  let appsImported = 0;
  let documentsImported = 0;
  let skippedDuplicates = 0;

  if (!fs.existsSync(manicTimeDbPath)) {
    return {
      ok: false,
      tagsImported: 0,
      usageImported: 0,
      appsImported: 0,
      documentsImported: 0,
      skippedDuplicates: 0,
      durationMs: Date.now() - startedAt,
      error: `ManicTime database not found at: ${manicTimeDbPath}`,
    };
  }

  let mtDb: ReturnType<typeof Object> | null = null;
  try {
    onProgress?.({ phase: 'scanning', imported: 0, total: 1, message: 'Opening ManicTime database (read-only)...' });
    const src = new DatabaseSync(manicTimeDbPath, { readOnly: true });
    mtDb = src;

    // Discover ReportId mapping from Ar_Timeline
    const timelines = src.prepare('SELECT ReportId, SchemaName FROM Ar_Timeline').all();
    let tagReportId = 1;
    let usageReportId = 2;
    let appReportId = 3;
    let docReportId = 4;

    for (const t of timelines) {
      const schema = String(t.SchemaName || '');
      const rid = Number(t.ReportId);
      if (schema.includes('Tags')) tagReportId = rid;
      else if (schema.includes('ComputerUsage')) usageReportId = rid;
      else if (schema.includes('Applications')) appReportId = rid;
      else if (schema.includes('Documents')) docReportId = rid;
    }

    // Load lookup maps for CommonGroup & CommonGroupList
    const commonGroups = new Map<number, { name: string; key: string; color: string }>();
    for (const g of src.prepare('SELECT CommonId, [Key], Name, Color FROM Ar_CommonGroup').all()) {
      const name = String(g.Name || 'Unknown');
      commonGroups.set(Number(g.CommonId), {
        name,
        key: String(g.Key || ''),
        color: normalizeMtColor(g.Color, name),
      });
    }

    const commonGroupLists = new Map<number, { name: string; color: string | null }>();
    for (const gl of src.prepare('SELECT CommonId, Name, Color FROM Ar_CommonGroupList').all()) {
      const name = String(gl.Name || '').trim();
      const rawColor = gl.Color ? normalizeMtColor(gl.Color, name) : null;
      commonGroupLists.set(Number(gl.CommonId), { name, color: rawColor });
    }

    const dest = chronoDb.getRawDb();
    const insertStmt = dest.prepare(
      `INSERT OR IGNORE INTO activities
       (track, start_ts, end_ts, name, detail, process_name, color, tag_id, source, source_key, is_ai_unreviewed)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'manictime', ?, 0)`
    );

    const countRows = (reportId: number) =>
      Number(src.prepare('SELECT COUNT(*) AS cnt FROM Ar_Activity WHERE ReportId = ?').get(reportId)?.cnt ?? 0);

    // 1. Import Tags
    const totalTags = countRows(tagReportId);
    onProgress?.({ phase: 'tags', imported: 0, total: totalTags, message: `Importing ${totalTags.toLocaleString()} tag blocks...` });

    const tagRows = src
      .prepare(
        `SELECT ActivityId, Name, CommonGroupListId, StartUtcTime, EndUtcTime, Notes
         FROM Ar_Activity WHERE ReportId = ? ORDER BY ActivityId ASC`
      )
      .all(tagReportId);

    dest.exec('BEGIN IMMEDIATE;');
    try {
      for (const r of tagRows) {
        const startTs = parseMtUtc(r.StartUtcTime);
        const endTs = parseMtUtc(r.EndUtcTime);
        if (!startTs || endTs <= startTs) continue;

        const rawName = String(r.Name || '').trim();
        if (!rawName) continue;
        const primaryTagName = rawName.split(',')[0].trim() || rawName;
        const gl = r.CommonGroupListId !== null ? commonGroupLists.get(Number(r.CommonGroupListId)) : undefined;
        const tagDef = chronoDb.ensureTag(primaryTagName, gl?.color ?? null);
        const notes = r.Notes ? String(r.Notes) : rawName !== primaryTagName ? rawName : null;

        const res = insertStmt.run(
          'tag',
          startTs,
          endTs,
          tagDef.name,
          notes,
          null,
          tagDef.color,
          tagDef.id,
          `mt:${tagReportId}:${r.ActivityId}`
        );
        if (res.changes > 0) tagsImported++;
        else skippedDuplicates++;
      }
      dest.exec('COMMIT;');
    } catch (e) {
      dest.exec('ROLLBACK;');
      throw e;
    }
    onProgress?.({ phase: 'tags', imported: totalTags, total: totalTags, message: `Imported ${tagsImported.toLocaleString()} tag blocks` });
    await yieldToEventLoop();

    // Helper for batched track import
    const importTrackInBatches = async (
      phase: 'usage' | 'apps' | 'documents',
      reportId: number,
      batchSize: number,
      handler: (r: Record<string, unknown>) => boolean
    ) => {
      const total = countRows(reportId);
      let processed = 0;
      let lastId = -1;

      const pageStmt = src.prepare(
        `SELECT ActivityId, Name, CommonGroupId, StartUtcTime, EndUtcTime
         FROM Ar_Activity
         WHERE ReportId = ? AND ActivityId > ?
         ORDER BY ActivityId ASC
         LIMIT ?`
      );

      while (true) {
        const batch = pageStmt.all(reportId, lastId, batchSize);
        if (batch.length === 0) break;

        dest.exec('BEGIN IMMEDIATE;');
        try {
          for (const r of batch) {
            lastId = Number(r.ActivityId);
            const inserted = handler(r);
            if (inserted) {
              if (phase === 'usage') usageImported++;
              else if (phase === 'apps') appsImported++;
              else documentsImported++;
            } else {
              skippedDuplicates++;
            }
          }
          dest.exec('COMMIT;');
        } catch (e) {
          dest.exec('ROLLBACK;');
          throw e;
        }

        processed += batch.length;
        onProgress?.({
          phase,
          imported: processed,
          total,
          message: `Importing ${phase}: ${processed.toLocaleString()} / ${total.toLocaleString()}`,
        });
        await yieldToEventLoop();
      }
    };

    // 2. Import ComputerUsage
    await importTrackInBatches('usage', usageReportId, 10000, (r) => {
      const startTs = parseMtUtc(r.StartUtcTime);
      const endTs = parseMtUtc(r.EndUtcTime);
      if (!startTs || endTs <= startTs) return false;
      const name = String(r.Name || 'Active');
      const color = name.toLowerCase() === 'active' ? '#22c55e' : '#52525b';
      const res = insertStmt.run(
        'usage',
        startTs,
        endTs,
        name,
        null,
        null,
        color,
        null,
        `mt:${usageReportId}:${r.ActivityId}`
      );
      return res.changes > 0;
    });

    // 3. Import Applications
    await importTrackInBatches('apps', appReportId, 15000, (r) => {
      const startTs = parseMtUtc(r.StartUtcTime);
      const endTs = parseMtUtc(r.EndUtcTime);
      if (!startTs || endTs <= startTs) return false;
      const g = r.CommonGroupId !== null ? commonGroups.get(Number(r.CommonGroupId)) : undefined;
      const appName = g?.name || 'Unknown';
      const proc = extractProcessFromKey(g?.key);
      const windowTitle = String(r.Name || '').trim() || null;
      const color = g?.color || hashColor(appName);
      const res = insertStmt.run(
        'app',
        startTs,
        endTs,
        appName,
        windowTitle,
        proc,
        color,
        null,
        `mt:${appReportId}:${r.ActivityId}`
      );
      return res.changes > 0;
    });

    // 4. Import Documents / URLs
    await importTrackInBatches('documents', docReportId, 15000, (r) => {
      const startTs = parseMtUtc(r.StartUtcTime);
      const endTs = parseMtUtc(r.EndUtcTime);
      if (!startTs || endTs <= startTs) return false;
      const g = r.CommonGroupId !== null ? commonGroups.get(Number(r.CommonGroupId)) : undefined;
      const fullDoc = String(r.Name || '').trim();
      const shortName = g?.name || fullDoc.slice(0, 60) || 'Document';
      const color = g?.color || hashColor(shortName);
      const res = insertStmt.run(
        'document',
        startTs,
        endTs,
        shortName,
        fullDoc || null,
        null,
        color,
        null,
        `mt:${docReportId}:${r.ActivityId}`
      );
      return res.changes > 0;
    });

    src.close();
    mtDb = null;

    onProgress?.({ phase: 'done', imported: 1, total: 1, message: 'ManicTime import complete!' });
    return {
      ok: true,
      tagsImported,
      usageImported,
      appsImported,
      documentsImported,
      skippedDuplicates,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    try {
      if (mtDb && typeof (mtDb as { close?: () => void }).close === 'function') {
        (mtDb as { close: () => void }).close();
      }
    } catch {
      // ignore
    }
    const msg = err instanceof Error ? err.message : String(err);
    onProgress?.({ phase: 'error', imported: 0, total: 1, message: msg });
    return {
      ok: false,
      tagsImported,
      usageImported,
      appsImported,
      documentsImported,
      skippedDuplicates,
      durationMs: Date.now() - startedAt,
      error: msg,
    };
  }
}
