import { canonicalBody, queryString, requestKey, type Query } from "./key";

// Adapted from dashboard-next/lib/engine.ts: same timeout and plain-language errors, plus
// a snapshot transport and a typed result that keeps "pending" (404) apart from errors.

export type Res<T> =
  | { state: "ok"; data: T }
  | { state: "pending" }
  | { state: "unavailable"; detail: string }
  | { state: "readonly" }
  | { state: "error"; detail: string };

export const ok = <T>(data: T): Res<T> => ({ state: "ok", data });
export const PENDING: Res<never> = { state: "pending" };

export class EngineDown extends Error {
  constructor() {
    super("The forecast engine is not responding on this computer.");
  }
}

export interface Reply {
  status: number;
  body: unknown;
}

export interface Transport {
  mode: "live" | "snapshot";
  capturedAt?: string;
  send(
    method: string,
    path: string,
    query?: Query,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<Reply>;
}

export function liveTransport(base = "/engine", timeout = 30000): Transport {
  return {
    mode: "live",
    async send(method, path, query, body, signal) {
      const abort = new AbortController();
      const cancel = () => abort.abort();
      if (signal?.aborted) abort.abort();
      signal?.addEventListener("abort", cancel, { once: true });
      const timer = setTimeout(cancel, timeout);
      let response: Response;
      try {
        response = await fetch(base + path + queryString(query), {
          method,
          headers:
            body === undefined
              ? undefined
              : { "Content-Type": "application/json" },
          body: body === undefined ? undefined : canonicalBody(body),
          signal: abort.signal,
        });
      } catch (error) {
        if (signal?.aborted) throw error;
        throw new EngineDown();
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
      }
      if ([502, 503, 504].includes(response.status) && path === "/health")
        throw new EngineDown();
      const parsed = await response
        .json()
        .catch(() => ({ detail: "The engine returned an unreadable response." }));
      return { status: response.status, body: parsed };
    },
  };
}

// Two layouts are read: this app's recorder ({captured_at, responses: {key: {file, status}}})
// and forecast-bench/scripts/snapshot_demo.py ({captured_at, entries: {key: file}, requests}).
interface SnapshotIndex {
  captured_at: string;
  responses?: Record<string, { file: string; status?: number } | string>;
  entries?: Record<string, string>;
  requests?: { key: string; status: number }[];
}

export async function snapshotTransport(
  base = "/snapshot",
): Promise<Transport | null> {
  let index: SnapshotIndex;
  try {
    const response = await fetch(`${base}/index.json`);
    if (!response.ok) return null;
    index = (await response.json()) as SnapshotIndex;
  } catch {
    return null;
  }
  const statuses = new Map((index.requests ?? []).map((r) => [r.key, r.status]));
  const responses: Record<string, { file: string; status?: number } | string> = {
    ...Object.fromEntries(
      Object.entries(index.entries ?? {}).map(([k, file]) => [k, { file, status: statuses.get(k) }]),
    ),
    ...(index.responses ?? {}),
  };
  const cache = new Map<string, Promise<unknown>>();
  const MUTATING = /^\/(runs\/[^/]+\/(submit|commentary)|overrides|notes)/;
  return {
    mode: "snapshot",
    capturedAt: index.captured_at,
    async send(method, path, query, body) {
      if (method !== "GET" && MUTATING.test(path))
        return { status: 405, body: { detail: "Saved data is read only." } };
      const entry = responses[requestKey(method, path, query, body)];
      if (!entry) return { status: 404, body: { detail: "Not in saved data" } };
      const file = typeof entry === "string" ? entry : entry.file;
      const status = typeof entry === "string" ? 200 : (entry.status ?? 200);
      if (!cache.has(file))
        cache.set(
          file,
          fetch(`${base}/${file}`).then((r) => {
            if (!r.ok) throw new Error(`Saved file ${file} is missing.`);
            return r.json();
          }),
        );
      return { status, body: await cache.get(file)! };
    },
  };
}

export function detailOf(body: unknown): string {
  if (!body || typeof body !== "object" || !("detail" in body)) return "";
  const detail = (body as { detail: unknown }).detail;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail))
    // FastAPI validation errors: [{loc: [...], msg}]
    return detail
      .map((d) =>
        d && typeof d === "object"
          ? `${((d as { loc?: unknown[] }).loc ?? []).join(".")}: ${(d as { msg?: string }).msg ?? ""}`
          : String(d),
      )
      .join("; ");
  return "";
}

const STOPPED = [502, 503, 504];

export function toRes<T>(reply: Reply): Res<T> {
  const detail = detailOf(reply.body);
  if (reply.status >= 200 && reply.status < 300)
    return { state: "ok", data: reply.body as T };
  if (reply.status === 404) return { state: "pending" };
  if (reply.status === 405) return { state: "readonly" };
  if (reply.status === 409)
    return { state: "unavailable", detail: detail || "Not available." };
  if (STOPPED.includes(reply.status))
    return { state: "error", detail: "The engine stopped responding." };
  return {
    state: "error",
    detail:
      reply.status < 500 && detail
        ? detail
        : "The engine could not process this request.",
  };
}

export class Engine {
  /** `onFailure` fires when the engine did not answer at all, so the app can check its health. */
  constructor(
    public transport: Transport,
    public onFailure?: () => void,
  ) {}
  get mode() {
    return this.transport.mode;
  }
  private async call(method: string, path: string, query?: Query, body?: unknown, signal?: AbortSignal): Promise<Reply> {
    try {
      const reply = await this.transport.send(method, path, query, body, signal);
      if (STOPPED.includes(reply.status)) this.onFailure?.();
      return reply;
    } catch (error) {
      if (error instanceof EngineDown) {
        this.onFailure?.();
        return { status: 503, body: { detail: "The engine stopped responding." } };
      }
      throw error;
    }
  }
  async get<T>(path: string, query?: Query, signal?: AbortSignal) {
    return toRes<T>(await this.call("GET", path, query, undefined, signal));
  }
  async post<T>(path: string, body: unknown, query?: Query, signal?: AbortSignal) {
    return toRes<T>(await this.call("POST", path, query, body, signal));
  }
  async raw(method: string, path: string, query?: Query, body?: unknown) {
    return this.call(method, path, query, body);
  }
}

/** True when the engine answers /health with ok. Never throws. */
export async function engineHealthy(timeout = 4000) {
  try {
    const health = await liveTransport("/engine", timeout).send("GET", "/health");
    return health.status === 200 && (health.body as { status?: string })?.status === "ok";
  } catch {
    return false;
  }
}

/**
 * How long the first health check waits. A cloud engine scaled to zero holds its first call while
 * it wakes (about 30 s measured on Azure), so a short wait would drop a visitor into saved data.
 * An engine that is not there at all is answered at once by the proxy, so this costs nothing then.
 */
export const WAKE_WAIT_MS = 90000;

export async function connect(options: { saved?: boolean; onFailure?: () => void } = {}): Promise<
  | { kind: "live"; engine: Engine }
  | { kind: "snapshot"; engine: Engine }
  | { kind: "down" }
> {
  if (!options.saved && (await engineHealthy(WAKE_WAIT_MS)))
    return { kind: "live", engine: new Engine(liveTransport(), options.onFailure) };
  const saved = await snapshotTransport();
  return saved ? { kind: "snapshot", engine: new Engine(saved) } : { kind: "down" };
}

export async function poll<T extends { status: string; error?: string }>(
  engine: Engine,
  path: string,
  signal?: AbortSignal,
  onTick?: (seconds: number) => void,
): Promise<T> {
  const started = Date.now();
  while (Date.now() - started < 180000) {
    if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
    const res = await engine.get<T>(path, undefined, signal);
    if (res.state !== "ok")
      throw new Error(
        res.state === "error" || res.state === "unavailable"
          ? res.detail
          : "This run is not available.",
      );
    if (res.data.status === "failed")
      throw new Error(res.data.error || "The engine could not complete this run.");
    if (res.data.status === "completed") return res.data;
    onTick?.(Math.round((Date.now() - started) / 1000));
    await new Promise((r) => setTimeout(r, 700));
  }
  throw new Error("The run is taking longer than three minutes.");
}
