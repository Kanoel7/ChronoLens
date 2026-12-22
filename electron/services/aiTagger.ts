import {
  AiTagRunResult,
  BatchAiDayItem,
  BatchAiTagProgress,
  BatchAiTagRequest,
  BatchAiTagResult,
  PeriodRecapChapter,
  PeriodRecapRequest,
  PeriodRecapResult,
} from '../../shared/types';
import { ChronoDatabase, formatLocalDate, getDayBounds } from '../db/database';
import { OpenAIAuthService } from './openaiAuth';

/** Reasoning models can take minutes, but a dead connection must not block tagging forever. */
const AI_REQUEST_TIMEOUT_MS = 10 * 60_000;

const DEFAULT_TAGS = [
  'Vibe Coding',
  'Job',
  'University',
  'Unreal Engine 5',
  'Optimizing Life',
  'Entertainment',
  'Resting',
  'English',
  'Music',
];

interface AiTagBlockSuggestion {
  start: string; // "HH:MM"
  end: string;   // "HH:MM"
  tag: string;
  notes?: string;
  confidence?: number;
}

function fmtHHMM(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function parseHHMMOnDay(dateStr: string, hhmm: string): number | null {
  const m = hhmm.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const [y, mo, d] = dateStr.split('-').map(Number);
  const h = Number(m[1]);
  const min = Number(m[2]);
  const sec = m[3] ? Number(m[3]) : 0;
  if (h === 24 && min === 0) {
    return new Date(y, mo - 1, d, 23, 59, 59, 999).getTime();
  }
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return new Date(y, mo - 1, d, h, min, sec, 0).getTime();
}

export class AiTaggerService {
  private schedulerTimer: NodeJS.Timeout | null = null;
  private lastAutoTaggedDate: string | null = null;
  private batchCancelRequested = false;

  constructor(
    private chronoDb: ChronoDatabase,
    private authService: OpenAIAuthService
  ) {}

  public cancelBatch(): void {
    this.batchCancelRequested = true;
  }

  public async autoTagRange(
    req: BatchAiTagRequest,
    onProgress?: (p: BatchAiTagProgress) => void
  ): Promise<BatchAiTagResult> {
    this.batchCancelRequested = false;

    const [fy, fm, fd] = req.fromDate.split('-').map(Number);
    const [ty, tm, td] = req.toDate.split('-').map(Number);
    const start = new Date(fy, fm - 1, fd);
    const end = new Date(ty, tm - 1, td);

    const dates: string[] = [];
    const cur = new Date(start);
    while (cur <= end && dates.length < 366) {
      dates.push(formatLocalDate(cur.getTime()));
      cur.setDate(cur.getDate() + 1);
    }

    const items: BatchAiDayItem[] = dates.map((d) => ({
      date: d,
      status: 'pending',
      blocksCreated: 0,
    }));

    const emit = (currentIndex: number, currentDate: string | null, finished: boolean) => {
      onProgress?.({
        currentIndex,
        totalDays: items.length,
        currentDate,
        items: items.map((x) => ({ ...x })),
        finished,
        cancelled: this.batchCancelRequested,
      });
    };

    const sleepCancelable = async (ms: number) => {
      const step = 200;
      let elapsed = 0;
      while (elapsed < ms && !this.batchCancelRequested) {
        await new Promise((r) => setTimeout(r, Math.min(step, ms - elapsed)));
        elapsed += step;
      }
    };

    emit(0, dates[0] ?? null, false);

    let taggedDays = 0;
    let skippedDays = 0;
    let failedDays = 0;
    let totalBlocksCreated = 0;

    for (let i = 0; i < items.length; i++) {
      if (this.batchCancelRequested) {
        for (let j = i; j < items.length; j++) {
          items[j].status = 'cancelled';
        }
        break;
      }

      const dStr = items[i].date;
      items[i].status = 'running';
      emit(i, dStr, false);

      const day = this.chronoDb.getDayTimeline(dStr);
      if (day.apps.length === 0) {
        items[i].status = 'skipped-empty';
        items[i].message = 'No tracked activity';
        skippedDays++;
        emit(i + 1, dStr, false);
        continue;
      }

      if (req.skipAlreadyTagged) {
        // Only skip if >= 65% of the day's active time is already covered by confirmed/manual tags.
        // Days with only a small partial tag will still have their untagged gaps filled by AI!
        const confirmedTaggedSec = day.tags
          .filter((t) => !t.isAiUnreviewed)
          .reduce((acc, t) => acc + Math.max(0, (t.endTs - t.startTs) / 1000), 0);
        const coverage = day.totalActiveSec > 0 ? confirmedTaggedSec / day.totalActiveSec : 0;
        if (coverage >= 0.65) {
          items[i].status = 'skipped-tagged';
          items[i].message = `Already ${Math.min(100, Math.round(coverage * 100))}% tagged`;
          skippedDays++;
          emit(i + 1, dStr, false);
          continue;
        }
      }

      // Auto-retry up to 2 times on transient rate-limit (429) / 5xx / network errors
      let res = await this.autoTagDay(dStr);
      const retryDelays = [3000, 8000];
      for (let attempt = 0; attempt < retryDelays.length && !res.ok && !this.batchCancelRequested; attempt++) {
        const errMsg = res.error || '';
        const isTransient =
          errMsg.includes('429') ||
          errMsg.includes('500') ||
          errMsg.includes('502') ||
          errMsg.includes('503') ||
          errMsg.includes('504') ||
          errMsg.toLowerCase().includes('fetch') ||
          errMsg.toLowerCase().includes('timeout') ||
          errMsg.toLowerCase().includes('network') ||
          errMsg.toLowerCase().includes('unexpected format');
        if (!isTransient) break;
        items[i].message = `Retrying (${attempt + 1}/${retryDelays.length})...`;
        emit(i, dStr, false);
        await sleepCancelable(retryDelays[attempt]);
        if (this.batchCancelRequested) break;
        res = await this.autoTagDay(dStr);
      }

      if (this.batchCancelRequested) {
        for (let j = i; j < items.length; j++) {
          items[j].status = 'cancelled';
        }
        break;
      }

      if (res.ok) {
        items[i].status = 'done';
        items[i].blocksCreated = res.blocksCreated;
        items[i].message = res.summary || `${res.blocksCreated} blocks`;
        taggedDays++;
        totalBlocksCreated += res.blocksCreated;
      } else {
        items[i].status = 'error';
        items[i].message = res.error || 'Failed';
        failedDays++;
      }
      emit(i + 1, dStr, false);

      // Gentle pacing between API calls so multi-month batches don't trip rate limits
      if (i < items.length - 1) {
        await sleepCancelable(350);
      }
    }

    emit(items.length, null, true);

    return {
      ok: failedDays === 0 && !this.batchCancelRequested,
      totalDays: items.length,
      taggedDays,
      skippedDays,
      failedDays,
      totalBlocksCreated,
      cancelled: this.batchCancelRequested,
      items,
    };
  }

  public startScheduler(): void {
    this.stopScheduler();
    this.schedulerTimer = setInterval(() => {
      this.checkDailySchedule().catch(() => {});
    }, 5 * 60 * 1000);
  }

  public stopScheduler(): void {
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
  }

  private async checkDailySchedule(): Promise<void> {
    const settings = this.chronoDb.getAppSettings();
    if (!settings.aiAutoTagEnabled) return;
    const status = this.authService.getStatus();
    if (!status.connected) return;

    const now = new Date();
    const today = formatLocalDate(now.getTime());
    if (this.lastAutoTaggedDate === today) return;

    const [targetH, targetM] = settings.aiAutoTagTime.split(':').map(Number);
    if (Number.isNaN(targetH) || Number.isNaN(targetM)) return;

    const currentMins = now.getHours() * 60 + now.getMinutes();
    const targetMins = targetH * 60 + targetM;
    if (currentMins < targetMins) return;

    const lastSaved = this.chronoDb.getSetting('lastAiAutoTagDate');
    if (lastSaved === today) {
      this.lastAutoTaggedDate = today;
      return;
    }

    const res = await this.autoTagDay(today);
    if (res.ok) {
      this.lastAutoTaggedDate = today;
      this.chronoDb.setSetting('lastAiAutoTagDate', today);
    }
  }

  /**
   * Compress a day's raw timeline into compact chronological 5-minute/semantic segments
   * so even a 14-hour day fits cleanly in ~1.5k-3k tokens.
   */
  private compressDayTimeline(dateStr: string): string {
    const day = this.chronoDb.getDayTimeline(dateStr);
    if (day.apps.length === 0) return '';

    const { dayStartTs } = getDayBounds(dateStr);
    // Group into 5-minute buckets for ultra-clean semantic compression
    const bucketMs = 5 * 60 * 1000;
    const lines: string[] = [];
    const bucketCount = Math.ceil((day.dayEndTs - dayStartTs) / bucketMs); // 276/300 on DST days

    // Intervals are assigned to the buckets they touch once, instead of rescanning the whole day
    const byBucket = <T extends { startTs: number; endTs: number }>(items: T[]): T[][] => {
      const res: T[][] = Array.from({ length: bucketCount }, () => []);
      for (const it of items) {
        const last = Math.min(bucketCount - 1, Math.ceil((it.endTs - dayStartTs) / bucketMs) - 1);
        for (let b = Math.floor((it.startTs - dayStartTs) / bucketMs); b <= last; b++) res[b].push(it);
      }
      return res;
    };
    const appsByBucket = byBucket(day.apps);
    const docsByBucket = byBucket(day.documents);

    for (let b = 0; b < bucketCount; b++) {
      const bStart = dayStartTs + b * bucketMs;
      const bEnd = bStart + bucketMs;

      const appDur = new Map<string, { sec: number; titles: Set<string> }>();
      for (const a of appsByBucket[b]) {
        const overlap = (Math.min(a.endTs, bEnd) - Math.max(a.startTs, bStart)) / 1000;
        if (overlap < 2) continue;
        const cur = appDur.get(a.name) || { sec: 0, titles: new Set<string>() };
        cur.sec += overlap;
        if (a.detail && cur.titles.size < 2) {
          cur.titles.add(a.detail.slice(0, 75));
        }
        appDur.set(a.name, cur);
      }

      if (appDur.size === 0) continue;

      const docDomains = new Set<string>();
      for (const d of docsByBucket[b]) {
        if (docDomains.size < 3) docDomains.add(d.name);
      }

      const sorted = Array.from(appDur.entries())
        .sort((a, b2) => b2[1].sec - a[1].sec)
        .slice(0, 3);

      const totalSec = sorted.reduce((acc, x) => acc + x[1].sec, 0);
      if (totalSec < 15) continue;

      const parts = sorted.map(([name, info]) => {
        const titles = Array.from(info.titles).join(' | ');
        const secStr = `${Math.round(info.sec)}s`;
        return titles ? `${name} (${secStr}: "${titles}")` : `${name} (${secStr})`;
      });

      const docStr = docDomains.size > 0 ? ` [docs: ${Array.from(docDomains).join(', ')}]` : '';
      lines.push(`${fmtHHMM(bStart)}-${fmtHHMM(bEnd)}: ${parts.join('; ')}${docStr}`);
    }

    return lines.join('\n');
  }

  public async autoTagDay(dateStr: string): Promise<AiTagRunResult> {
    const settings = this.chronoDb.getAppSettings();
    const model = settings.aiModel || 'gpt-6.2-sol';
    const reasoningEffort = settings.aiReasoningEffort || 'low';

    const compressed = this.compressDayTimeline(dateStr);
    if (!compressed) {
      return {
        ok: false,
        date: dateStr,
        blocksCreated: 0,
        modelUsed: model,
        error: 'No tracked application activity found for this date.',
      };
    }

    const existingTags = this.chronoDb.listTags().filter((t) => !t.isArchived);
    const tagNames = existingTags.length > 0 ? existingTags.map((t) => t.name) : DEFAULT_TAGS;
    const tagListText = tagNames.join(', ');
    const allowedTags = settings.aiAllowNewTags ? null : new Set(tagNames.map((n) => n.toLowerCase()));

    const ruleLines = this.chronoDb
      .listTagRules()
      .filter((r) => r.enabled && (r.matchApp || r.matchTitle || r.matchUrl))
      .map((r) => {
        const conds = [
          r.matchApp && `app contains "${r.matchApp}"`,
          r.matchTitle && `window title contains "${r.matchTitle}"`,
          r.matchUrl && `URL contains "${r.matchUrl}"`,
        ].filter(Boolean);
        return `- ${conds.join(' AND ')} => "${r.tagName}"`;
      });

    const dayTimeline = this.chronoDb.getDayTimeline(dateStr);
    const dayAppNames = dayTimeline.topApps.map((a) => a.name);
    const corrections = this.chronoDb.getRelevantAiCorrections(dayAppNames, 15);
    const correctionsText = corrections.map((c) => {
      const titlesPart = c.sampleTitles.length > 0 ? ` | Titles [${c.sampleTitles.slice(0, 2).join(' / ')}]` : '';
      const notesPart = c.notes ? ` | Note: "${c.notes.slice(0, 60)}"` : '';
      return `- Apps [${c.apps.join(', ')}]${titlesPart}${notesPart} => NEVER tag as "${c.wrongTag}", ALWAYS tag as "${c.correctTag}"`;
    });

    const examples = this.chronoDb.getHistoricalTagExamples(45);
    const fewShotText =
      examples.length > 0
        ? examples
            .slice(0, 14)
            .map((ex) => `- "${ex.tag}": typical apps [${ex.apps.join(', ')}], sample titles [${ex.sampleTitles.slice(0, 3).join(' / ')}]`)
            .join('\n')
        : 'No historical examples yet.';

    const systemPrompt = [
      'You are ChronoLens AI, an expert personal time-tracking analyst.',
      'Your job is to group a user\'s raw daily computer activity into clean, conceptual semantic time blocks (typically 15 min to 3 hours each).',
      'Think conceptually, NOT by individual executable names: e.g. T3 Code + YouTube tutorial about AI + Chrome GitHub = one cohesive "Vibe Coding" block.',
      'Absorb brief distractions (e.g. 1-2 minutes checking Telegram or Spotify) into the surrounding deep-work block instead of fragmenting the timeline.',
      'LEARNING FROM CORRECTIONS: Strictly obey "User-defined exact rules" and "Past AI mistakes corrected by the user" — if a pattern matches a previous correction, ALWAYS use the corrected tag and NEVER repeat the wrong tag.',
      'STRICT NON-OVERLAP RULE: Blocks MUST be strictly mutually exclusive and non-overlapping (every block must have start >= previous block\'s end).',
      'Never emit two overlapping blocks for the same time window — if multiple activities occur in a window, assign that entire window to the single dominant / higher-priority tag so total tagged hours never double-count or exceed actual computer usage.',
      'Do not overlap with any already-existing confirmed/manual tag blocks listed in the prompt.',
      settings.aiAllowNewTags
        ? `Prefer these existing tags: [${tagListText}]. You may invent a concise new tag only if nothing fits.`
        : `Use ONLY tags from this exact list: [${tagListText}].`,
      'Return ONLY valid JSON with this exact shape: {"summary":"1 sentence day summary","blocks":[{"start":"HH:MM","end":"HH:MM","tag":"Tag Name","notes":"short context","confidence":0.9}]}',
      'Do not include markdown code fences or extra prose. Blocks must be sorted chronologically and must have start < end.',
    ].join('\n');

    const getLockedBlocks = () =>
      this.chronoDb.getDayTimeline(dateStr).tags.filter((t) => t.source !== 'ai' || !t.isAiUnreviewed);
    const lockedBlocks = getLockedBlocks();
    const lockedText =
      lockedBlocks.length > 0
        ? lockedBlocks.map((b) => `- ${fmtHHMM(b.startTs)}-${fmtHHMM(b.endTs)}: "${b.name}" (already tagged, do not overlap)`).join('\n')
        : 'None.';

    const userPrompt = [
      `Date: ${dateStr}`,
      '',
      'Already-existing confirmed/manual tag blocks for this day (do NOT overlap these):',
      lockedText,
      '',
      ...(correctionsText.length > 0
        ? ['Past AI mistakes corrected by the user (CRITICAL — never repeat these):', ...correctionsText, '']
        : []),
      'User historical tag patterns (few-shot reference):',
      fewShotText,
      '',
      ...(ruleLines.length > 0
        ? ['User-defined exact rules (highest priority, always follow them):', ...ruleLines, '']
        : []),
      'Compressed 5-minute activity log for this day:',
      compressed,
    ].join('\n');

    try {
      const authStatus = this.authService.getStatus();
      let rawResponseText = '';

      if (authStatus.mode === 'chatgpt-oauth' && authStatus.connected) {
        rawResponseText = await this.callChatGptSubscription(model, reasoningEffort, systemPrompt, userPrompt);
      } else if (settings.aiHasApiKey) {
        rawResponseText = await this.callOpenAiApiKey(model, systemPrompt, userPrompt);
      } else {
        return {
          ok: false,
          date: dateStr,
          blocksCreated: 0,
          modelUsed: model,
          error: 'No AI provider connected. Connect your ChatGPT account or add an API key in Settings.',
        };
      }

      const parsed = this.extractJson(rawResponseText);
      if (!parsed || !Array.isArray(parsed.blocks)) {
        return {
          ok: false,
          date: dateStr,
          blocksCreated: 0,
          modelUsed: model,
          error: 'AI returned an unexpected format. Please try again.',
        };
      }

      // Parse, sort chronologically, and enforce strict non-overlap against both locked blocks and sibling AI blocks
      const candidates: Array<{ startTs: number; endTs: number; tag: string; notes: string | null; confidence: number }> = [];
      for (const b of parsed.blocks) {
        if (!b.start || !b.end || !b.tag) continue;
        const sTs = parseHHMMOnDay(dateStr, b.start);
        const eTs = parseHHMMOnDay(dateStr, b.end);
        if (!sTs || !eTs || eTs <= sTs) continue;
        if (allowedTags && !allowedTags.has(String(b.tag).trim().toLowerCase())) continue;
        candidates.push({
          startTs: sTs,
          endTs: eTs,
          tag: String(b.tag).trim(),
          notes: b.notes ? String(b.notes).trim() : null,
          confidence: typeof b.confidence === 'number' ? b.confidence : 0.85,
        });
      }

      // Higher-priority (longer duration & higher confidence) wins overlaps; then sort chronologically
      candidates.sort((a, b) => a.startTs - b.startTs || b.endTs - a.endTs);

      // Helper to subtract an occupied interval [occStart, occEnd] from a list of intervals
      const subtractInterval = (
        pieces: Array<{ startTs: number; endTs: number }>,
        occStart: number,
        occEnd: number
      ) => {
        const next: Array<{ startTs: number; endTs: number }> = [];
        for (const p of pieces) {
          if (occEnd <= p.startTs || occStart >= p.endTs) {
            next.push(p);
          } else {
            if (p.startTs < occStart) next.push({ startTs: p.startTs, endTs: occStart });
            if (p.endTs > occEnd) next.push({ startTs: occEnd, endTs: p.endTs });
          }
        }
        return next;
      };

      // Re-read: the user may have tagged something by hand while the model was thinking
      const occupied: Array<{ startTs: number; endTs: number }> = getLockedBlocks().map((b) => ({
        startTs: b.startTs,
        endTs: b.endTs,
      }));

      // Process candidates prioritizing higher confidence / longer blocks so dominant tag claims the window
      const prioritized = [...candidates].sort(
        (a, b) => (b.endTs - b.startTs) * b.confidence - (a.endTs - a.startTs) * a.confidence
      );

      const finalBlocks: typeof candidates = [];
      const minBlockMs = 2 * 60 * 1000; // ignore tiny <2 min leftover slivers

      for (const c of prioritized) {
        let pieces = [{ startTs: c.startTs, endTs: c.endTs }];
        for (const occ of occupied) {
          pieces = subtractInterval(pieces, occ.startTs, occ.endTs);
          if (pieces.length === 0) break;
        }
        for (const p of pieces) {
          if (p.endTs - p.startTs < minBlockMs) continue;
          finalBlocks.push({ ...c, startTs: p.startTs, endTs: p.endTs });
          occupied.push({ startTs: p.startTs, endTs: p.endTs });
        }
      }

      finalBlocks.sort((a, b) => a.startTs - b.startTs);

      // Replace previous unreviewed AI blocks in one step; manual/confirmed blocks stay intact
      const created = finalBlocks.length;
      this.chronoDb.transaction(() => {
        this.chronoDb.discardUnreviewedAiTagsForDay(dateStr);
        for (const b of finalBlocks) {
          this.chronoDb.createTagBlock({
            startTs: b.startTs,
            endTs: b.endTs,
            tagName: b.tag,
            notes: b.notes,
            source: 'ai',
            aiConfidence: b.confidence,
            isAiUnreviewed: true,
          });
        }
      });

      return {
        ok: true,
        date: dateStr,
        blocksCreated: created,
        modelUsed: model,
        summary: typeof parsed.summary === 'string' ? parsed.summary : undefined,
      };
    } catch (err) {
      return {
        ok: false,
        date: dateStr,
        blocksCreated: 0,
        modelUsed: model,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public async generatePeriodRecap(req: PeriodRecapRequest): Promise<PeriodRecapResult> {
    const settings = this.chronoDb.getAppSettings();
    const model = req.model || settings.recapModel || settings.aiModel || 'gpt-6.2-sol';
    const reasoningEffort = req.reasoningEffort || settings.recapReasoningEffort || 'medium';
    const language = req.language || settings.recapLanguage || 'Russian';

    const digest = this.chronoDb.buildPeriodDigest(req.fromDate, req.toDate);
    if (!digest.hasData) {
      return {
        ok: false,
        fromDate: req.fromDate,
        toDate: req.toDate,
        language,
        modelUsed: model,
        granularity: digest.granularity,
        estimatedInputTokens: 0,
        error: 'No tracked activity found in the selected period.',
      };
    }

    const systemPrompt = [
      'You are ChronoLens AI, a perceptive personal biographer and time-analytics assistant.',
      `Write your ENTIRE response strictly in ${language}. Every single field (headline, overview, chapter periods, chapter titles, chapter summaries, highlights) MUST be written naturally and fluently in ${language}.`,
      'Your task is to turn the user\'s compressed chronological activity digest into a clear, engaging, honest narrative recap of what they focused on during this period and how their focus evolved from start to finish (e.g., early period vs mid period vs late period).',
      'Reference concrete themes, projects, apps, and tags from the digest — avoid generic filler. Keep it concise, readable, and insightful.',
      'Return ONLY valid JSON with this exact schema:',
      '{"headline":"short title","overview":"2-3 sentence executive summary","chapters":[{"period":"time sub-range","title":"chapter title","summary":"2-3 concise sentences"}],"highlights":["3 to 5 crisp bullet takeaways"]}',
      'Include 3 to 6 chronological chapters covering the full span. Do not include markdown fences or extra prose.',
    ].join('\n');

    try {
      const authStatus = this.authService.getStatus();
      let rawText = '';

      if (authStatus.mode === 'chatgpt-oauth' && authStatus.connected) {
        rawText = await this.callChatGptSubscription(model, reasoningEffort, systemPrompt, digest.digestText);
      } else if (settings.aiHasApiKey) {
        rawText = await this.callOpenAiApiKey(model, systemPrompt, digest.digestText);
      } else {
        return {
          ok: false,
          fromDate: req.fromDate,
          toDate: req.toDate,
          language,
          modelUsed: model,
          granularity: digest.granularity,
          estimatedInputTokens: digest.estimatedTokens,
          error: 'No AI provider connected. Connect your ChatGPT account in Settings first.',
        };
      }

      const parsed = this.extractGenericJson<{
        headline?: string;
        overview?: string;
        chapters?: PeriodRecapChapter[];
        highlights?: string[];
      }>(rawText);

      if (!parsed || (!parsed.overview && !parsed.chapters)) {
        return {
          ok: false,
          fromDate: req.fromDate,
          toDate: req.toDate,
          language,
          modelUsed: model,
          granularity: digest.granularity,
          estimatedInputTokens: digest.estimatedTokens,
          error: 'AI returned an unexpected format. Please try again.',
        };
      }

      return {
        ok: true,
        fromDate: req.fromDate,
        toDate: req.toDate,
        language,
        modelUsed: model,
        granularity: digest.granularity,
        estimatedInputTokens: digest.estimatedTokens,
        headline: parsed.headline || 'Period Recap',
        overview: parsed.overview || '',
        chapters: Array.isArray(parsed.chapters) ? parsed.chapters : [],
        highlights: Array.isArray(parsed.highlights) ? parsed.highlights : [],
      };
    } catch (err) {
      return {
        ok: false,
        fromDate: req.fromDate,
        toDate: req.toDate,
        language,
        modelUsed: model,
        granularity: digest.granularity,
        estimatedInputTokens: digest.estimatedTokens,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async callChatGptSubscription(
    model: string,
    reasoningEffort: string,
    systemPrompt: string,
    userPrompt: string
  ): Promise<string> {
    const { accessToken, accountId } = await this.authService.getValidAccessToken();

    const headers: Record<string, string> = {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      'OpenAI-Beta': 'responses=experimental',
      originator: 'codex_cli_rs',
    };
    if (accountId) {
      headers['chatgpt-account-id'] = accountId;
    }

    const resp = await fetch('https://chatgpt.com/backend-api/codex/responses', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        reasoning: { effort: reasoningEffort },
        instructions: systemPrompt,
        input: [{ role: 'user', content: [{ type: 'input_text', text: userPrompt }] }],
        store: false,
        stream: true,
      }),
      signal: AbortSignal.timeout(AI_REQUEST_TIMEOUT_MS),
    });

    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(`ChatGPT subscription request failed (${resp.status}): ${errText.slice(0, 260)}`);
    }

    const sseText = await resp.text();
    let collected = '';
    for (const line of sseText.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const dataStr = trimmed.slice(5).trim();
      if (!dataStr || dataStr === '[DONE]') continue;
      try {
        const evt = JSON.parse(dataStr) as {
          type?: string;
          delta?: string;
          response?: { output?: Array<{ content?: Array<{ text?: string }> }> };
        };
        if (evt.type === 'response.output_text.delta' && typeof evt.delta === 'string') {
          collected += evt.delta;
        } else if (evt.type === 'response.completed' && !collected) {
          const fallback = evt.response?.output?.[0]?.content?.[0]?.text;
          if (fallback) collected = fallback;
        }
      } catch {
        // ignore non-json SSE lines
      }
    }
    return collected;
  }

  private async callOpenAiApiKey(model: string, systemPrompt: string, userPrompt: string): Promise<string> {
    const apiKey = this.chronoDb.getSecret('aiApiKey');
    const settings = this.chronoDb.getAppSettings();
    const baseUrl = settings.aiApiBaseUrl.replace(/\/+$/, '');

    const resp = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
      signal: AbortSignal.timeout(AI_REQUEST_TIMEOUT_MS),
    });

    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(`OpenAI API request failed (${resp.status}): ${errText.slice(0, 260)}`);
    }

    const json = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return json.choices?.[0]?.message?.content || '';
  }

  private extractJson(raw: string): { summary?: string; blocks: AiTagBlockSuggestion[] } | null {
    return this.extractGenericJson<{ summary?: string; blocks: AiTagBlockSuggestion[] }>(raw);
  }

  private extractGenericJson<T>(raw: string): T | null {
    const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    try {
      return JSON.parse(cleaned) as T;
    } catch {
      const start = cleaned.indexOf('{');
      const end = cleaned.lastIndexOf('}');
      if (start >= 0 && end > start) {
        try {
          return JSON.parse(cleaned.slice(start, end + 1)) as T;
        } catch {
          return null;
        }
      }
      return null;
    }
  }
}
