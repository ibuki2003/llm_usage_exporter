export type Logger = (
  event: string,
  fields?: Record<string, unknown>,
) => void;

export const log: Logger = (event, fields = {}) => {
  console.error(
    [
      new Date().toISOString(),
      event.replaceAll("_", " "),
      ...Object.entries(fields).map(([key, value]) => `${key}=${value}`),
    ].join(" | "),
  );
};

interface Pending {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
}

interface Session {
  child: Deno.ChildProcess;
  writer: WritableStreamDefaultWriter<Uint8Array>;
  pending: Map<number, Pending>;
  ready: Promise<void>;
  readers: Promise<void>[];
  stopped?: Promise<void>;
  failed?: Error;
}

async function readLines(
  stream: ReadableStream<Uint8Array>,
  receive: (line: string) => void,
) {
  let buffered = "";
  for await (const chunk of stream.pipeThrough(new TextDecoderStream())) {
    buffered += chunk;
    let end: number;
    while ((end = buffered.indexOf("\n")) >= 0) {
      receive(buffered.slice(0, end));
      buffered = buffered.slice(end + 1);
    }
  }
  if (buffered) receive(buffered);
}

export class AppServer {
  private session?: Session;
  private nextId = 0;
  private closed = false;

  constructor(
    private readonly command = ["codex", "app-server"],
    private readonly timeoutMs = 10_000,
    private readonly logger: Logger = log,
  ) {}

  private start(): Session {
    const child = new Deno.Command(this.command[0], {
      args: this.command.slice(1),
      stdin: "piped",
      stdout: "piped",
      stderr: "piped",
    }).spawn();
    const session: Session = {
      child,
      writer: child.stdin.getWriter(),
      pending: new Map(),
      ready: Promise.resolve(),
      readers: [],
    };
    this.session = session;
    this.logger("app_server_started", { pid: child.pid });
    session.readers = [
      readLines(child.stdout, (line) => {
        if (!line.trim()) return;
        const message = JSON.parse(line);
        if (typeof message.method === "string") {
          if (message.id !== undefined) {
            this.logger("unsupported_server_request", {
              pid: child.pid,
              method: message.method,
            });
            // This exporter never initiates a turn or interactive authentication.
            void this.send(session, {
              id: message.id,
              error: { code: -32601, message: "Unsupported server request" },
            }).catch((error) => this.fail(session, error));
          }
          return;
        }
        const pending = session.pending.get(message.id);
        if (!pending) return;
        if (message.error) {
          pending.reject(
            new Error(
              `RPC error ${message.error.code}: ${message.error.message}`,
            ),
          );
        } else if ("result" in message) {
          pending.resolve(message.result);
        } else {
          throw new Error("Invalid app-server response");
        }
      }).then(
        () => this.fail(session, new Error("app-server stdout closed")),
        () => this.fail(session, new Error("Invalid app-server stdout stream")),
      ),
      readLines(child.stderr, (line) => {
        this.logger("app_server_stderr", { pid: child.pid, message: line });
      }).catch(() =>
        this.fail(session, new Error("app-server stderr read failed"))
      ),
    ];
    void child.status.then((status) => {
      this.logger("app_server_exited", { pid: child.pid, ...status });
      this.fail(session, new Error(`app-server exited (code ${status.code})`));
    });
    session.ready = (async () => {
      await this.request(session, "initialize", {
        clientInfo: { name: "codex_usage_exporter", version: "0.1.0" },
      });
      await this.send(session, { method: "initialized", params: {} });
    })().catch((error) => {
      // A failed handshake leaves this connection unusable.
      this.fail(session, error);
      throw error;
    });
    return session;
  }

  private async send(session: Session, message: unknown) {
    if (session.failed) throw session.failed;
    await session.writer.write(
      new TextEncoder().encode(JSON.stringify(message) + "\n"),
    );
  }

  private async request(session: Session, method: string, params: unknown) {
    const id = ++this.nextId;
    const started = performance.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<unknown>((resolve, reject) => {
        session.pending.set(id, { resolve, reject });
        timer = setTimeout(() => {
          this.logger("rpc_timeout", {
            pid: session.child.pid,
            id,
            method,
            timeout_ms: this.timeoutMs,
          });
          this.fail(
            session,
            new Error(`${method} timed out after ${this.timeoutMs}ms`),
          );
        }, this.timeoutMs);
        void this.send(session, { id, method, params }).catch((error) => {
          this.fail(session, error);
        });
      });
    } catch (error) {
      this.logger("rpc_failed", {
        pid: session.child.pid,
        id,
        method,
        duration_ms: Math.round(performance.now() - started),
        error: String(error),
      });
      throw error;
    } finally {
      clearTimeout(timer);
      session.pending.delete(id);
    }
  }

  private fail(session: Session, error: Error) {
    if (session.failed) return;
    session.failed = error;
    this.logger("app_server_stopping", {
      pid: session.child.pid,
      reason: error.message,
    });
    for (const pending of session.pending.values()) pending.reject(error);
    session.stopped = (async () => {
      const kill = (signal: Deno.Signal) => {
        try {
          session.child.kill(signal);
        } catch (error) {
          // Deno can report an already-reaped child before status observers run.
          if (
            !(error instanceof Deno.errors.NotFound) &&
            !(error instanceof TypeError &&
              error.message === "Child process has already terminated")
          ) throw error;
        }
      };
      kill("SIGTERM");
      const timer = setTimeout(() => {
        this.logger("app_server_kill", { pid: session.child.pid });
        kill("SIGKILL");
      }, 1000);
      try {
        await session.child.status;
      } finally {
        clearTimeout(timer);
        await session.writer.close().catch(() => {});
        session.writer.releaseLock();
        await Promise.all(session.readers);
      }
    })();
  }

  private async getSession(): Promise<Session> {
    if (this.closed) throw new Error("App-server client is closed");
    if (this.session?.failed) {
      await this.session.stopped;
      if (this.closed) throw new Error("App-server client is closed");
    }
    // Recheck after awaiting cleanup: concurrent scrapes share one process.
    const session = this.session && !this.session.failed
      ? this.session
      : this.start();
    try {
      await session.ready;
      return session;
    } catch (error) {
      await session.stopped;
      throw error;
    }
  }

  async readConfig(cwd: string): Promise<unknown> {
    const session = await this.getSession();
    return await this.request(session, "config/read", {
      includeLayers: false,
      cwd,
    });
  }

  async readRateLimits(): Promise<unknown> {
    const session = await this.getSession();
    try {
      return await this.request(session, "account/rateLimits/read", {});
    } catch (error) {
      // Transport failures stop the session at their source. A normal RPC error
      // only fails this request and does not require restarting the server.
      await session.stopped;
      throw error;
    }
  }

  async close() {
    this.closed = true;
    if (this.session) {
      this.fail(this.session, new Error("Exporter shutting down"));
      await this.session.stopped;
    }
  }
}
