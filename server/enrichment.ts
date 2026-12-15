// Background enrichment: bounded concurrency, retry with exponential backoff,
// persisted status, resumable after restart (state lives in game_metadata).
import type { CoverageReport } from '../core/types';
import { ProviderError, type MetadataProvider } from './igdb';
import type { Store } from './store';

export interface WorkerOptions {
  concurrency?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  /** How long an "unmatched" result is cached before IGDB is asked again. */
  unmatchedRecheckMs?: number;
  now?: () => number;
  log?: (msg: string) => void;
}

export class EnrichmentWorker {
  private running: Promise<void> | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private readonly inFlight = new Set<number>();
  private readonly concurrency: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly unmatchedRecheckMs: number;
  private readonly now: () => number;
  private readonly log: (msg: string) => void;
  private generation = 0;

  constructor(
    private readonly store: Store,
    private provider: MetadataProvider | null,
    private providerNote: string | null = null,
    opts: WorkerOptions = {},
  ) {
    this.concurrency = opts.concurrency ?? 2;
    this.baseBackoffMs = opts.baseBackoffMs ?? 30_000;
    this.maxBackoffMs = opts.maxBackoffMs ?? 60 * 60_000;
    this.unmatchedRecheckMs = opts.unmatchedRecheckMs ?? 30 * 24 * 60 * 60_000;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? (() => {});
  }

  /** Switch provider (e.g. demo ↔ Steam). In-flight batches of the old provider are discarded. */
  setProvider(provider: MetadataProvider | null, note: string | null): void {
    this.provider = provider;
    this.providerNote = note;
    this.generation++;
    this.inFlight.clear();
  }

  isRunning(): boolean {
    return this.running !== null;
  }

  coverage(): CoverageReport {
    return {
      ...this.store.coverage(),
      running: this.isRunning(),
      providerAvailable: this.provider !== null,
      providerNote: this.providerNote,
    };
  }

  /** Kick off (or keep) the background loop. Never blocks the caller. */
  start(): void {
    if (!this.provider || this.running) return;
    const gen = this.generation;
    this.running = this.loop().finally(() => {
      this.running = null;
      // Provider switched mid-run: start over with the new one.
      if (gen !== this.generation) this.start();
      else this.scheduleRetry();
    });
  }

  /** For tests and shutdown: resolves when the current loop finishes. */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  /** Manual retry of unmatched and failed lookups. Returns how many were queued. */
  retryLookups(): number {
    const n = this.store.requeueLookups();
    this.start();
    return n;
  }

  stop(): void {
    this.provider = null;
    this.generation++;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private scheduleRetry(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (!this.provider) return;
    const next = this.store.nextRetryAt();
    if (next === null) return;
    const delay = Math.max(1000, next - this.now());
    this.retryTimer = setTimeout(() => this.start(), delay);
    this.retryTimer.unref?.();
  }

  private async loop(): Promise<void> {
    const gen = this.generation;
    while (this.provider && gen === this.generation) {
      const provider = this.provider;
      const size = provider.batchSize;
      const ids = this.store.dueForEnrichment(size * this.concurrency, this.now(), this.inFlight);
      if (ids.length === 0) return;
      const batches: number[][] = [];
      for (let i = 0; i < ids.length; i += size) batches.push(ids.slice(i, i + size));
      await Promise.all(batches.map((b) => this.processBatch(provider, b, gen)));
    }
  }

  private async processBatch(provider: MetadataProvider, ids: number[], gen: number): Promise<void> {
    ids.forEach((id) => this.inFlight.add(id));
    try {
      const results = await provider.lookup(ids);
      if (gen !== this.generation) return;
      const at = new Date(this.now()).toISOString();
      for (const id of ids) {
        const r = results.get(id);
        if (r) this.store.saveMetadata(id, provider.name, r, at);
        else this.store.markUnmatched(id, provider.name, this.now() + this.unmatchedRecheckMs, at);
      }
    } catch (e) {
      if (gen !== this.generation) return;
      const msg = e instanceof Error ? e.message : String(e);
      const temporary = !(e instanceof ProviderError) || e.temporary;
      this.log(`enrichment batch failed (${temporary ? 'temporary' : 'permanent'}): ${msg}`);
      const at = new Date(this.now()).toISOString();
      for (const id of ids) {
        const attempts = this.store.attempts(id);
        // Permanent errors still retry, just at the slowest rate.
        const backoff = temporary
          ? Math.min(this.maxBackoffMs, this.baseBackoffMs * 2 ** attempts)
          : this.maxBackoffMs;
        this.store.markError(id, msg, this.now() + backoff, at);
      }
    } finally {
      ids.forEach((id) => this.inFlight.delete(id));
    }
  }
}
