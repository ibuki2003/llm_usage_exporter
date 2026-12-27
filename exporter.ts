import { AppServer, log, type Logger } from "./app_server.ts";

interface UsageWindow {
  used_percent?: number;
  reset_at?: number;
  limit_window_seconds?: number;
}

interface Usage {
  rate_limit?: {
    primary_window?: UsageWindow;
    secondary_window?: UsageWindow;
  };
  credits?: {
    has_credits?: boolean;
    unlimited?: boolean;
    balance?: string;
  };
}

interface RateLimitWindow {
  usedPercent?: number;
  resetsAt?: number;
  windowDurationMins?: number;
}

interface RateLimitSnapshot {
  primary?: RateLimitWindow | null;
  secondary?: RateLimitWindow | null;
  credits?: {
    hasCredits?: boolean;
    unlimited?: boolean;
    balance?: string | null;
  } | null;
}

export function rateLimitsUsage(result: unknown): Usage {
  if (
    !result || typeof result !== "object" || !("rateLimits" in result) ||
    !result.rateLimits || typeof result.rateLimits !== "object"
  ) {
    throw new Error("Invalid account/rateLimits/read response");
  }
  const snapshot = result.rateLimits as RateLimitSnapshot;
  function window(value?: RateLimitWindow | null): UsageWindow | undefined {
    return value
      ? {
        used_percent: value.usedPercent,
        reset_at: value.resetsAt,
        limit_window_seconds: typeof value.windowDurationMins === "number"
          ? value.windowDurationMins * 60
          : undefined,
      }
      : undefined;
  }
  return {
    rate_limit: {
      primary_window: window(snapshot.primary),
      secondary_window: window(snapshot.secondary),
    },
    credits: snapshot.credits
      ? {
        has_credits: snapshot.credits.hasCredits,
        unlimited: snapshot.credits.unlimited,
        balance: snapshot.credits.balance ?? undefined,
      }
      : undefined,
  };
}

export function usageMetrics(usage: Usage): string {
  const lines: string[] = [];
  function gauge(
    name: string,
    help: string,
    samples: Array<[string, number | undefined]>,
  ) {
    lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} gauge`);
    for (const [labels, value] of samples) {
      if (typeof value === "number" && Number.isFinite(value)) {
        lines.push(`${name}${labels} ${value}`);
      }
    }
  }

  const windows = [
    usage.rate_limit?.primary_window,
    usage.rate_limit?.secondary_window,
  ].flatMap((window): Array<[string, UsageWindow]> => {
    const seconds = window?.limit_window_seconds;
    if (
      !window || typeof seconds !== "number" ||
      !Number.isFinite(seconds) || seconds <= 0
    ) return [];
    const label = seconds === 18000
      ? "5h"
      : seconds === 604800
      ? "7d"
      : `${seconds}s`;
    return [[label, window]];
  });
  for (
    const [suffix, help, field] of [
      ["used_percent", "Usage percentage (0 to 100).", "used_percent"],
      ["reset_timestamp_seconds", "Reset time as Unix seconds.", "reset_at"],
      [
        "window_seconds",
        "Rate limit window duration in seconds.",
        "limit_window_seconds",
      ],
    ] as const
  ) {
    gauge(
      `codex_usage_${suffix}`,
      help,
      windows.map(([name, window]) => [`{window="${name}"}`, window?.[field]]),
    );
  }

  const credits = usage.credits;
  gauge("codex_credits_available", "Whether credits are available.", [
    [
      "",
      typeof credits?.has_credits === "boolean"
        ? Number(credits.has_credits)
        : undefined,
    ],
  ]);
  gauge("codex_credits_unlimited", "Whether credits are unlimited.", [
    [
      "",
      typeof credits?.unlimited === "boolean"
        ? Number(credits.unlimited)
        : undefined,
    ],
  ]);
  gauge("codex_credits_balance", "Remaining credit balance.", [
    ["", credits?.balance?.trim() ? Number(credits.balance) : undefined],
  ]);
  return lines.join("\n") + "\n";
}

export function createHandler(
  source: { readRateLimits(): Promise<unknown> },
  logger: Logger = log,
  now: () => number = () => performance.now(),
): (request: Request) => Promise<Response> {
  const cacheTtlMs = 270_000;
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

if (import.meta.main) {
  const port = Number(Deno.env.get("PORT") ?? "30090");
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535");
  }
  const timeout = Number(Deno.env.get("CODEX_RPC_TIMEOUT_MS") ?? "10000");
  if (!Number.isInteger(timeout) || timeout <= 0) {
    throw new Error("CODEX_RPC_TIMEOUT_MS must be a positive integer");
  }
  const client = new AppServer(
    [Deno.env.get("CODEX_BIN") ?? "codex", "app-server"],
    timeout,
    log,
  );
  const server = Deno.serve(
    {
      hostname: Deno.env.get("HOST") ?? "0.0.0.0",
      port,
      onListen: ({ hostname, port }) =>
        log("exporter_started", { hostname, port }),
    },
    createHandler(client),
  );
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    log("exporter_stopping");
    await client.close();
    await server.shutdown();
  };
  Deno.addSignalListener("SIGINT", shutdown);
  Deno.addSignalListener("SIGTERM", shutdown);
  try {
    await server.finished;
  } finally {
    await client.close();
    Deno.removeSignalListener("SIGINT", shutdown);
    Deno.removeSignalListener("SIGTERM", shutdown);
  }
}
