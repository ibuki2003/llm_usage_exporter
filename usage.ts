interface UsageWindow {
  used_percent?: number;
  reset_at?: number;
  limit_window_seconds?: number;
}

export interface Usage {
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
