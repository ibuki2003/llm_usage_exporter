import { parse } from "@std/yaml";
import { z } from "zod";

const schema = z.strictObject({
  host: z.string().min(1).default("0.0.0.0"),
  port: z.int().min(1).max(65535).default(30090),
  cache_ttl_seconds: z.number().nonnegative().default(270),
  codex: z.strictObject({
    command: z.array(z.string().min(1)).min(1).default(["codex", "app-server"]),
    rpc_timeout_seconds: z.number().positive().default(10),
    kill_timeout_seconds: z.number().positive().default(1),
  }).prefault({}),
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
