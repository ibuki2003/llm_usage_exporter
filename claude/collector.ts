import type { Collector, Snapshot } from "../collector.ts";
import { log, type Logger } from "../log.ts";
import { metric } from "../prometheus.ts";
import { fetchUsage, readAccessToken } from "./api.ts";
import { parseUsage, type Usage, usageMetrics } from "./usage.ts";

export interface ClaudeOptions {
  credentialsPath: string;
  cacheTtlMs: number;
  fetchTimeoutMs: number;
  maxBackoffMs: number;
}

/** Keeps serving the last successful usage while fetches are failing. */
export class ClaudeCollector implements Collector {
  private usage?: Usage;
  private fetchedAt?: number;
  private credentialsPresent?: boolean;
  private lastToken?: string;
  private nextFetchAt = 0;
  private consecutiveFailures = 0;
  private successCount = 0;
  private failureCount = 0;
  private pending?: Promise<void>;

  constructor(
    private readonly options: ClaudeOptions,
    private readonly logger: Logger = log,
  ) {}

  /** Re-reads the file every time, since the token is rotated externally. */
  private async loadToken(): Promise<string | undefined> {
    const path = this.options.credentialsPath;
    try {
      const token = await readAccessToken(path);
      if (this.credentialsPresent !== true) {
        this.logger("claude_credentials_loaded", { path });
      }
      this.credentialsPresent = true;
      return token;
    } catch (error) {
      if (this.credentialsPresent !== false) {
        this.logger("claude_credentials_unavailable", {
          path,
          error: String(error),
        });
      }
      this.credentialsPresent = false;
    }
  }

  private refresh(): Promise<void> {
    return this.pending ??= this.refreshIfDue()
      .finally(() => this.pending = undefined);
  }

  private async refreshIfDue() {
    const token = await this.loadToken();
    if (token === undefined) return;
    // A replaced token may fix the failure, so it does not wait for backoff.
    const retryNow = this.consecutiveFailures > 0 && token !== this.lastToken;
    if (performance.now() < this.nextFetchAt && !retryNow) return;

    this.lastToken = token;
    const { cacheTtlMs, fetchTimeoutMs, maxBackoffMs } = this.options;
    let waitMs = cacheTtlMs;
    try {
      this.usage = parseUsage(await fetchUsage(token, fetchTimeoutMs));
      this.fetchedAt = Date.now() / 1000;
      this.consecutiveFailures = 0;
      this.successCount++;
    } catch (error) {
      this.consecutiveFailures++;
      this.failureCount++;
      waitMs = Math.min(
        2 ** this.consecutiveFailures * cacheTtlMs,
        maxBackoffMs,
      );
      this.logger("claude_fetch_failed", {
        error: String(error),
        attempts: this.consecutiveFailures,
        backoff_ms: waitMs,
      });
    }
    this.nextFetchAt = performance.now() + waitMs;
  }

  async snapshot(): Promise<Snapshot> {
    await this.refresh();
    return {
      usage: this.usage ?? null,
      error: !this.credentialsPresent
        ? "Credentials unavailable"
        : this.consecutiveFailures > 0
        ? "Usage collection failed"
        : null,
      fetched_at: this.fetchedAt ?? null,
    };
  }

  async metrics(): Promise<string> {
    await this.refresh();
    return usageMetrics(this.usage ?? {}) +
      metric(
        "counter",
        "claude_quota_fetch_success_total",
        "Successful upstream fetches.",
        [[{}, this.successCount]],
      ) +
      metric(
        "counter",
        "claude_quota_fetch_failure_total",
        "Failed upstream fetches.",
        [[{}, this.failureCount]],
      ) +
      metric(
        "gauge",
        "claude_quota_last_fetch_timestamp_seconds",
        "Unix seconds of the last successful fetch.",
        [[{}, this.fetchedAt ?? 0]],
      ) +
      metric(
        "gauge",
        "claude_quota_credentials_present",
        "Whether the credentials file is loadable.",
        [[{}, Number(this.credentialsPresent)]],
      );
  }

  async ready(): Promise<boolean> {
    return await this.loadToken() !== undefined;
  }
}
