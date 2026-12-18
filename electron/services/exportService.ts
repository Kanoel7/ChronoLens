import fs from 'fs';
import type { ActivityInterval, SearchQuery } from '../../shared/types';
import type { ChronoDatabase } from '../db/database';

function csvCell(v: unknown): string {
  let s = String(v ?? '');
  // Window titles come from arbitrary web pages: stop spreadsheets from running them as formulas
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

function csvRow(it: ActivityInterval): string {
  return [
    csvCell(it.track),
    csvCell(new Date(it.startTs).toISOString()),
    csvCell(new Date(it.endTs).toISOString()),
    Math.round((it.endTs - it.startTs) / 1000),
    csvCell(it.name),
    csvCell(it.detail),
    csvCell(it.processName),
    csvCell(it.source),
  ].join(',');
}

/** Writes every activity matching the query, page by page, without loading the history in memory. */
export async function exportActivities(
  chronoDb: ChronoDatabase,
  query: SearchQuery,
  format: 'csv' | 'json',
  filePath: string
): Promise<void> {
  const file = await fs.promises.open(filePath, 'w');
  try {
    // The BOM makes Excel read Cyrillic and other non-ASCII titles correctly
    await file.write(format === 'csv' ? '\uFEFFTrack,Start,End,DurationSeconds,Name,Detail,Process,Source' : '[');
    let first = true;
    for (const page of chronoDb.searchPages(query)) {
      const chunk =
        format === 'csv'
          ? '\n' + page.map(csvRow).join('\n')
          : (first ? '\n' : ',\n') + page.map((it) => '  ' + JSON.stringify(it)).join(',\n');
      first = false;
      await file.write(chunk);
    }
    if (format === 'json') await file.write('\n]\n');
  } finally {
    await file.close();
  }
}
