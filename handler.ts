import { log, type Logger } from "./log.ts";
import { rateLimitsUsage, type Usage, usageMetrics } from "./usage.ts";

export function createHandler(
  source: { readRateLimits(): Promise<unknown> },
  cacheTtlMs: number,
  logger: Logger = log,
  now: () => number = () => performance.now(),
): (request: Request) => Promise<Response> {
  let cached: { usage: Usage; expiresAt: number } | undefined;
  let pending: Promise<Usage> | undefined;

  async function readUsage(): Promise<Usage> {
    if (cached && now() < cached.expiresAt) return cached.usage;
    if (pending) return pending;
    pending = (async () => {
      const usage = rateLimitsUsage(await source.readRateLimits());
      cached = { usage, expiresAt: now() + cacheTtlMs };
      return usage;
    })();
    try {
      return await pending;
    } finally {
      pending = undefined;
    }
  }

  return async (request) => {
    const path = new URL(request.url).pathname;
    if (path !== "/metrics" && path !== "/usage") {
      return new Response("Not found\n", { status: 404 });
    }
    if (request.method !== "GET") {
      return new Response("Method not allowed\n", {
        status: 405,
        headers: { Allow: "GET" },
      });
    }
    if (path === "/usage") {
      try {
        return Response.json(await readUsage());
      } catch (e) {
        logger("usage_failed", { error: String(e) });
        return Response.json({ error: "Usage collection failed" }, {
          status: 502,
        });
      }
    }
    let metrics = "";
    let success = 0;
    const started = performance.now();
    try {
      metrics = usageMetrics(await readUsage());
      success = 1;
    } catch (e) {
      logger("scrape_failed", { error: String(e) });
    }
    metrics +=
      "# HELP codex_usage_scrape_success Whether usage collection succeeded.\n";
    metrics += "# TYPE codex_usage_scrape_success gauge\n";
    metrics += `codex_usage_scrape_success ${success}\n`;
    metrics +=
      "# HELP codex_usage_scrape_duration_seconds Usage collection duration.\n";
    metrics += "# TYPE codex_usage_scrape_duration_seconds gauge\n";
    metrics += `codex_usage_scrape_duration_seconds ${
      (performance.now() - started) / 1000
    }\n`;
    return new Response(metrics, {
      headers: { "Content-Type": "text/plain; version=0.0.4; charset=utf-8" },
    });
  };
}
