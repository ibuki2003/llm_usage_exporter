import { AppServer } from "./app_server.ts";
import { loadConfig } from "./config.ts";
import { createHandler } from "./handler.ts";
import { log } from "./log.ts";

const config = loadConfig(Deno.args[0]);
const client = new AppServer(
  config.codex.command,
  config.codex.rpc_timeout_seconds * 1000,
  config.codex.kill_timeout_seconds * 1000,
);
const server = Deno.serve(
  {
    hostname: config.host,
    port: config.port,
    onListen: ({ hostname, port }) =>
      log("exporter_started", { hostname, port }),
  },
  createHandler(client, config.cache_ttl_seconds * 1000),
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
