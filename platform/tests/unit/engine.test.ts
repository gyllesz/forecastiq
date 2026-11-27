import { describe, expect, it } from "vitest";
import { Engine, EngineDown, type Reply, type Transport } from "@/lib/engine";
import { runKey } from "@/lib/runcache";
import { startRun } from "@/lib/session";

class Fake implements Transport {
  mode = "live" as const;
  calls: string[] = [];
  constructor(private handler: (method: string, path: string, body?: unknown) => Reply | Error) {}
  async send(method: string, path: string, _q?: unknown, body?: unknown): Promise<Reply> {
    this.calls.push(`${method} ${path}`);
    const out = this.handler(method, path, body);
    if (out instanceof Error) throw out;
    return out;
  }
}
const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), map: m };
};
const done = (id: string) => ({ status: 200, body: { id, status: "completed", dataset_id: "d", as_of: "2025-06" } });
const body = { dataset_id: "d", as_of: "2025-06" };

describe("failed calls", () => {
  it("tell the app the engine stopped instead of throwing", async () => {
    let failures = 0;
    const engine = new Engine(new Fake(() => new EngineDown()), () => failures++);
    const res = await engine.get("/runs/x");
    expect(res.state).toBe("error");
    expect(failures).toBe(1);
  });
  it("treat a 502 from the proxy as stopped too", async () => {
    let failures = 0;
    const engine = new Engine(new Fake(() => ({ status: 502, body: { detail: "The forecast engine is not responding." } })), () => failures++);
    await engine.post("/overrides", {});
    expect(failures).toBe(1);
  });
  it("do not report ordinary 4xx answers as a stopped engine", async () => {
    let failures = 0;
    const engine = new Engine(new Fake(() => ({ status: 409, body: { detail: "x" } })), () => failures++);
    await engine.get("/runs/x/drivers");
    expect(failures).toBe(0);
  });
});

describe("run reuse", () => {
  it("keys a run by dataset, as_of and frequency", () => {
    expect(runKey(body, "monthly")).not.toBe(runKey({ ...body, as_of: "2025-07" }, "monthly"));
    expect(runKey(body, "monthly")).not.toBe(runKey(body, "weekly"));
    expect(runKey(body, "monthly")).toBe(runKey({ as_of: "2025-06", dataset_id: "d" }, "monthly"));
  });
  it("finds the remembered run even though the engine minted a new dataset id", async () => {
    const store = memory();
    const keyBody = { dataset: "workbooks", as_of: "2025-06" };
    store.setItem(runKey(keyBody, "monthly"), "run-1");
    const fake = new Fake((m, p) => (p === "/runs/run-1" ? done("run-1") : new Error("unexpected " + m + p)));
    const out = await startRun(new Engine(fake), { dataset_id: "brand-new-id", as_of: "2025-06" }, { frequency: "monthly", store, keyBody });
    expect(out.run.id).toBe("run-1");
    expect(fake.calls).toEqual(["GET /runs/run-1"]);
  });
  it("reuses a completed run id from the session instead of starting one", async () => {
    const store = memory();
    store.setItem(runKey(body, "monthly"), "run-1");
    const fake = new Fake((m, p) => (p === "/runs/run-1" ? done("run-1") : new Error("unexpected " + m + p)));
    const { run } = await startRun(new Engine(fake), body, { frequency: "monthly", store });
    expect(run.id).toBe("run-1");
    expect(fake.calls).toEqual(["GET /runs/run-1"]);
  });
  it("starts a run when the remembered one is gone, and remembers the new one", async () => {
    const store = memory();
    store.setItem(runKey(body, "monthly"), "stale");
    const fake = new Fake((m, p) =>
      p === "/runs/stale" ? { status: 404, body: {} }
      : m === "POST" && p === "/runs" ? { status: 202, body: { id: "run-2", status: "queued" } }
      : done("run-2"),
    );
    const { run } = await startRun(new Engine(fake), body, { frequency: "monthly", store });
    expect(run.id).toBe("run-2");
    expect(store.getItem(runKey(body, "monthly"))).toBe("run-2");
  });
  it("starts a run when the remembered one failed", async () => {
    const store = memory();
    store.setItem(runKey(body, "monthly"), "bad");
    const fake = new Fake((m, p) =>
      p === "/runs/bad" ? { status: 200, body: { id: "bad", status: "failed" } }
      : m === "POST" ? { status: 202, body: { id: "run-3", status: "queued" } }
      : done("run-3"),
    );
    expect((await startRun(new Engine(fake), body, { frequency: "monthly", store })).run.id).toBe("run-3");
  });
  it("takes the engine's own reuse (200, reused) without waiting", async () => {
    const fake = new Fake((m) =>
      m === "POST" ? { status: 200, body: { id: "run-4", status: "completed", reused: true } } : done("run-4"),
    );
    const out = await startRun(new Engine(fake), body, { frequency: "monthly", store: memory() });
    expect(out.reused).toBe(true);
  });
  it("tells the progress panel which step it is on", async () => {
    const steps: string[] = [];
    const fake = new Fake((m) => (m === "POST" ? { status: 202, body: { id: "r", status: "queued" } } : done("r")));
    await startRun(new Engine(fake), body, { frequency: "monthly", store: memory(), onStep: (s) => steps.push(s) });
    expect(steps).toEqual(["starting", "running"]);
  });
});
