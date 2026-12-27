import type { Collector, Snapshot } from "../collector.ts";
import { log, type Logger } from "../log.ts";
import { metric } from "../prometheus.ts";
import { rateLimitsUsage, type Usage, usageMetrics } from "./usage.ts";

interface Cached {
  usage: Usage;
  fetchedAt: number;
  expiresAt: number;
}

export class CodexCollector implements Collector {
  private cached?: Cached;
  private pending?: Promise<Cached>;

  constructor(
    private readonly source: { readRateLimits(): Promise<unknown> },
    private readonly cacheTtlMs: number,
    private readonly logger: Logger = log,
  ) {}

  private async read(): Promise<Cached> {
    if (this.cached && performance.now() < this.cached.expiresAt) {
      return this.cached;
    }
    this.pending ??= this.fetch().finally(() => this.pending = undefined);
    return await this.pending;
  }

  private async fetch(): Promise<Cached> {
    try {
      const usage = rateLimitsUsage(await this.source.readRateLimits());
      return this.cached = {
        usage,
        fetchedAt: Date.now() / 1000,
        expiresAt: performance.now() + this.cacheTtlMs,
      };
    } catch (error) {
      this.logger("codex_fetch_failed", { error: String(error) });
      throw error;
    }
  }

  async snapshot(): Promise<Snapshot> {
    try {
      const { usage, fetchedAt } = await this.read();
      return { usage, error: null, fetched_at: fetchedAt };
    } catch {
      return {
        usage: null,
        error: "Usage collection failed",
        fetched_at: null,
      };
    }
  }

  async metrics(): Promise<string> {
    const started = performance.now();
    let metrics = "";
    let success = 0;
    try {
      metrics = usageMetrics((await this.read()).usage);
      success = 1;
    } catch {
      // Logged once by fetch(); reported below as scrape_success 0.
    }
    return metrics +
      metric(
        "gauge",
        "codex_usage_scrape_success",
        "Whether usage collection succeeded.",
        [[{}, success]],
      ) +
      metric(
        "gauge",
        "codex_usage_scrape_duration_seconds",
        "Usage collection duration.",
        [[{}, (performance.now() - started) / 1000]],
      );
  }

  ready(): Promise<boolean> {
    return Promise.resolve(true);
  }
}
