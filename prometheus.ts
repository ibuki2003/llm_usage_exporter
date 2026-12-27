export type Sample = [labels: Record<string, string>, value?: number];

/** Formats one metric family, skipping samples without a finite value. */
export function metric(
  type: "gauge" | "counter",
  name: string,
  help: string,
  samples: Sample[],
): string {
  const lines = [`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`];
  for (const [labels, value] of samples) {
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    const pairs = Object.entries(labels)
      .map(([key, label]) => `${key}=${JSON.stringify(label)}`);
    lines.push(
      `${name}${pairs.length ? `{${pairs.join(",")}}` : ""} ${value}`,
    );
  }
  return lines.join("\n") + "\n";
}
