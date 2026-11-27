// Test engine shaped exactly like contract v1 and v2. Read-only responses replay the
// recorded snapshot (public/snapshot: the invented demo data, recorded from the engine by
// forecastiq-synthetic-data/tools/record-snapshot.mjs). Submissions, overrides and notes are kept in memory
// as contract v2 section 3 describes; overrides, submitted versions with their factors and the change
// log follow the engine (tests/fixture-versions.ts).
//
// Replay: tsx tests/fixture-engine.ts 8211
// Record: tsx tests/fixture-engine.ts 8211 --record http://127.0.0.1:8031
//   forwards to the real engine and saves every read the app makes into public/snapshot
//   (drive the app through it with forecastiq-synthetic-data/tools/record-snapshot.mjs).
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { requestKey, type Query } from "../lib/key";
import type { RunFactor } from "../lib/events";
import { applyOverrides, changeRows, versionSplit, type StoredOverride, type Version } from "./fixture-versions";

const root = join(import.meta.dirname, "..", "public", "snapshot");
const port = Number(process.argv[2] ?? 8211);
const recordFrom = process.argv.includes("--record") ? process.argv[process.argv.indexOf("--record") + 1] : null;
if (recordFrom) {
  if (existsSync(root)) rmSync(root, { recursive: true });
  mkdirSync(join(root, "responses"), { recursive: true });
}
const index = (recordFrom
  ? { captured_at: new Date().toISOString(), source: `recorded from the live engine at ${recordFrom}`, responses: {} }
  : JSON.parse(readFileSync(join(root, "index.json"), "utf8"))) as {
  captured_at: string;
  responses: Record<string, { file: string; status?: number }>;
};
const MUTATING = /^\/(runs\/[^/]+\/(submit|commentary|export\.xlsx)|overrides|notes|submissions|__reset|__commentary)/;

const overrides: StoredOverride[] = [];
const notes: { id: string; product: string; month: string; text: string; by: string; created_at: string }[] = [];
let commentary = "Orders came in above the 3-month average. Check before use.";
const submissions: { submission_id: string; run_id: string; submitted_at: string; by?: string; version: Version }[] = [];

function replay(method: string, path: string, query: Query, body?: unknown) {
  const entry = index.responses[requestKey(method, path, query, body)];
  if (!entry) return null;
  return { status: entry.status ?? 200, body: JSON.parse(readFileSync(join(root, entry.file), "utf8")) };
}

/** The run's split with overrides and the given factors, as a submitted version stores it. */
function split(runId: string, factors: RunFactor[]): Version {
  const r = replay("GET", `/runs/${runId}/phasing`, { annual_total: 100 });
  const status = replay("GET", `/runs/${runId}`, {})?.body as { as_of?: string; latest_actual_month?: string } | undefined;
  return r ? versionSplit(applyOverrides(r.body, overrides), factors, status?.as_of ?? status?.latest_actual_month) : {};
}

/** Factors as the engine takes them: a list (the submit body, or the change log's JSON query). */
function readFactors(value: unknown): RunFactor[] | null {
  try {
    const list = typeof value === "string" ? JSON.parse(value) : (value ?? []);
    return Array.isArray(list) && list.every((f) => f && typeof f.product === "string" && typeof f.month === "string" && typeof f.percent === "number" && typeof f.enabled === "boolean")
      ? list.map((f) => ({ ...f, payback: f.payback ?? 1 }))
      : null;
  } catch {
    return null;
  }
}

async function record(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, text: string) {
  const url = new URL(req.url ?? "/", "http://x");
  // For POSTs the first answer wins, so ids stay consistent (a second dataset POST would
  // mint a new id). GETs always refresh, so a polled run ends recorded as completed.
  const seen = index.responses[requestKey(req.method ?? "GET", url.pathname, Object.fromEntries(url.searchParams.entries()), text ? JSON.parse(text) : undefined)];
  if (seen && req.method === "POST") {
    res.writeHead(seen.status ?? 200, { "Content-Type": "application/json" });
    return res.end(readFileSync(join(root, seen.file)));
  }
  const upstream = await fetch(recordFrom + url.pathname + url.search, {
    method: req.method,
    headers: text ? { "Content-Type": "application/json" } : undefined,
    body: text || undefined,
  });
  const bytes = Buffer.from(await upstream.arrayBuffer());
  const type = upstream.headers.get("content-type") ?? "application/json";
  if (type.includes("json") && !MUTATING.test(url.pathname) && url.pathname !== "/health") {
    const key = requestKey(req.method ?? "GET", url.pathname, Object.fromEntries(url.searchParams.entries()), text ? JSON.parse(text) : undefined);
    const file = index.responses[key]?.file ?? `responses/r${String(Object.keys(index.responses).length + 1).padStart(4, "0")}.json`;
    writeFileSync(join(root, file), bytes);
    index.responses[key] = { file, status: upstream.status };
    writeFileSync(join(root, "index.json"), JSON.stringify(index, null, 1));
  }
  const headers: Record<string, string> = { "Content-Type": type };
  const disposition = upstream.headers.get("content-disposition");
  if (disposition) headers["Content-Disposition"] = disposition;
  res.writeHead(upstream.status, headers);
  res.end(bytes);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  const query = Object.fromEntries(url.searchParams.entries());
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString();
  if (recordFrom) return record(req, res, text);
  const body = text ? JSON.parse(text) : undefined;
  const send = (status: number, value: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(value));
  };
  const path = url.pathname;
  const now = new Date().toISOString();
  if (path === "/health") return send(200, { status: "ok", version: "fixture" });
  if (path === "/__reset" && req.method === "POST") {
    overrides.length = 0;
    notes.length = 0;
    submissions.length = 0;
    commentary = "Orders came in above the 3-month average. Check before use.";
    return send(200, { reset: true });
  }
  // Tests set what the next rewrite from numbers returns.
  if (path === "/__commentary" && req.method === "POST") {
    commentary = String(body?.text ?? "");
    return send(200, { text: commentary });
  }
  if (/^\/runs\/[^/]+\/commentary$/.test(path) && req.method === "POST") return send(200, { text: commentary, source: "template" });
  if (path === "/notes" && req.method === "POST") {
    if (!body?.text?.trim()) return send(422, { detail: "text is required" });
    const note = { id: `n${notes.length + 1}`, ...body, created_at: now };
    notes.push(note);
    return send(201, note);
  }
  if (path === "/notes") return send(200, notes.filter((n) => !query.product || n.product === query.product));
  if (path === "/overrides" && req.method === "POST") {
    if (!body?.reason?.trim()) return send(422, { detail: "reason is required" });
    const o = { id: `o${overrides.length + 1}`, ...body, created_at: now };
    overrides.push(o);
    return send(201, o);
  }
  if (path === "/overrides") return send(200, overrides.filter((o) => !query.product || o.product === query.product));
  const del = path.match(/^\/overrides\/([^/]+)$/);
  if (del && req.method === "DELETE") {
    const i = overrides.findIndex((o) => o.id === del[1]);
    if (i < 0) return send(404, { detail: "Not found" });
    overrides.splice(i, 1);
    return send(200, { deleted: del[1] });
  }
  if (path === "/submissions") return send(200, submissions.map((s) => ({ submission_id: s.submission_id, run_id: s.run_id, submitted_at: s.submitted_at })));
  const submit = path.match(/^\/runs\/([^/]+)\/submit$/);
  if (submit && req.method === "POST") {
    const factors = readFactors(body?.factors);
    if (!factors) return send(422, { detail: "factors must be a list of factors" });
    const s = { submission_id: `s${submissions.length + 1}`, run_id: submit[1], submitted_at: now, by: body?.by, version: split(submit[1], factors) };
    submissions.push(s);
    return send(201, { submission_id: s.submission_id, run_id: s.run_id, submitted_at: s.submitted_at });
  }
  const changes = path.match(/^\/runs\/([^/]+)\/changes$/);
  if (changes) {
    const last = submissions.at(-1);
    if (!last) return send(404, { detail: "No monthly submissions yet" });
    const factors = readFactors(query.factors);
    if (!factors) return send(422, { detail: "factors must be a list of factors" });
    return send(200, changeRows(last.version, split(changes[1], factors), last.run_id === changes[1]));
  }
  if (path.endsWith("/export.xlsx")) {
    res.writeHead(200, { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": 'attachment; filename="forecast.xlsx"' });
    return res.end(Buffer.from("PK fixture workbook"));
  }
  const found = replay(req.method ?? "GET", path, query, body);
  if (!found) return send(404, { detail: "Not Found" });
  send(found.status, /\/phasing$/.test(path) ? applyOverrides(found.body, overrides) : found.body);
});
server.listen(port, "127.0.0.1", () => console.log(`fixture engine on ${port}`));
