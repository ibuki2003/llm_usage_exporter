import { parse } from "@std/yaml";
import { z } from "zod";

function expandHome(path: string): string {
  return path.replace(/^~(?=\/)/, () => Deno.env.get("HOME") ?? "~");
}

const schema = z.strictObject({
  host: z.string().min(1).default("0.0.0.0"),
  port: z.int().min(1).max(65535).default(30090),
  codex: z.strictObject({
    cache_ttl_seconds: z.number().nonnegative().default(270),
    command: z.array(z.string().min(1)).min(1).default(["codex", "app-server"]),
    rpc_timeout_seconds: z.number().positive().default(10),
    kill_timeout_seconds: z.number().positive().default(1),
  }).prefault({}),
  claude: z.strictObject({
    credentials_path: z.string().min(1).transform(expandHome),
    cache_ttl_seconds: z.number().positive().default(120),
    fetch_timeout_seconds: z.number().positive().default(10),
    max_backoff_seconds: z.number().positive().default(3600),
  }).optional(),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(path?: string): Config {
  const raw = path === undefined ? {} : parse(Deno.readTextFileSync(path));
  const result = schema.safeParse(raw ?? {});
  if (!result.success) {
    throw new Error(`Invalid ${path}:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
