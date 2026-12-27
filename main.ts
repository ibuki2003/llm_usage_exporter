import { ClaudeCollector } from "./claude/collector.ts";
import { AppServer } from "./codex/app_server.ts";
import { CodexCollector } from "./codex/collector.ts";
import type { Collector } from "./collector.ts";
import { loadConfig } from "./config.ts";
import { createHandler } from "./handler.ts";
import { log } from "./log.ts";

const config = loadConfig(Deno.args[0]);
const client = new AppServer(
  config.codex.command,
  config.codex.rpc_timeout_seconds * 1000,
  config.codex.kill_timeout_seconds * 1000,
);
const collectors: Record<string, Collector> = {
  codex: new CodexCollector(client, config.codex.cache_ttl_seconds * 1000),
};
if (config.claude) {
  collectors.claude = new ClaudeCollector({
    credentialsPath: config.claude.credentials_path,
    cacheTtlMs: config.claude.cache_ttl_seconds * 1000,
    fetchTimeoutMs: config.claude.fetch_timeout_seconds * 1000,
    maxBackoffMs: config.claude.max_backoff_seconds * 1000,
  });
}
const server = Deno.serve(
  {
    hostname: config.host,
    port: config.port,
    onListen: ({ hostname, port }) =>
      log("exporter_started", { hostname, port }),
  },
  createHandler(collectors),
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
