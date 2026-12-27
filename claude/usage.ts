import { metric } from "../prometheus.ts";

interface Bucket {
  /** 0 to 100. */
  used_percent?: number;
  /** Unix seconds. */
  reset_at?: number;
}

export type Usage = Record<string, Bucket>;

/** Discovers buckets by shape so that newly added ones need no code change. */
export function parseUsage(response: unknown): Usage {
  if (
    !response || typeof response !== "object" || Array.isArray(response)
  ) {
    throw new Error("Invalid usage API response");
  }
  const usage: Usage = {};
  for (const [name, value] of Object.entries(response)) {
    if (!value || typeof value !== "object") continue;
    if (!("utilization" in value) && !("resets_at" in value)) continue;
    const resetAt = Date.parse(value.resets_at) / 1000;
    usage[name] = {
      used_percent: typeof value.utilization === "number"
        ? value.utilization
        : undefined,
      reset_at: Number.isFinite(resetAt) ? resetAt : undefined,
    };
  }
  return usage;
}

export function usageMetrics(usage: Usage): string {
  const buckets = Object.entries(usage);
  return metric(
    "gauge",
    "claude_quota_utilization",
    "Claude OAuth quota utilization ratio (0 to 1) per bucket.",
    buckets.map(([bucket, { used_percent }]) => [
      { bucket },
      used_percent === undefined ? undefined : used_percent / 100,
    ]),
  ) + metric(
    "gauge",
    "claude_quota_resets_at_seconds",
    "Reset time as Unix seconds.",
    buckets.map(([bucket, { reset_at }]) => [{ bucket }, reset_at]),
  );
}
