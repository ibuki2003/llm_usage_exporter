import type { Collector } from "./collector.ts";

export function createHandler(
  collectors: Record<string, Collector>,
): (request: Request) => Promise<Response> {
  const sources = Object.values(collectors);

  async function metrics(): Promise<Response> {
    const parts = await Promise.all(sources.map((source) => source.metrics()));
    return new Response(parts.join(""), {
      headers: { "Content-Type": "text/plain; version=0.0.4; charset=utf-8" },
    });
  }

  async function usage(): Promise<Response> {
    const entries = await Promise.all(
      Object.entries(collectors).map(async ([name, source]) =>
        [name, await source.snapshot()] as const
      ),
    );
    const available = entries.some(([, { usage }]) => usage !== null);
    return Response.json(Object.fromEntries(entries), {
      status: available ? 200 : 502,
    });
  }

  async function ready(): Promise<Response> {
    const results = await Promise.all(sources.map((source) => source.ready()));
    return results.every(Boolean)
      ? new Response("ready\n")
      : new Response("not ready\n", { status: 503 });
  }

  const routes = new Map<string, () => Response | Promise<Response>>([
    ["/metrics", metrics],
    ["/usage", usage],
    ["/healthz", () => new Response("ok\n")],
    ["/readyz", ready],
  ]);

  return async (request) => {
    const route = routes.get(new URL(request.url).pathname);
    if (!route) return new Response("Not found\n", { status: 404 });
    if (request.method !== "GET") {
      return new Response("Method not allowed\n", {
        status: 405,
        headers: { Allow: "GET" },
      });
    }
    return await route();
  };
}
