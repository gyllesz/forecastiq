import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isAllowed, MAX_BODY_BYTES } from "@/lib/engine-policy";
import { GET, POST, DELETE } from "@/app/engine/[...path]/route";

describe("isAllowed: only what the UI calls", () => {
  it.each([
    ["GET", "health"],
    ["GET", "runs/abc123"],
    ["GET", "runs/abc123/headline"],
    ["GET", "runs/abc123/phasing"],
    ["GET", "runs/abc123/miss"],
    ["GET", "runs/abc123/arrived"],
    ["GET", "runs/abc123/changes"],
    ["GET", "runs/abc123/drivers"],
    ["GET", "runs/abc123/adjustments"],
    ["GET", "datasets/d-1/observed"],
    ["GET", "datasets/d-1/customers"],
    ["GET", "submissions"],
    ["GET", "overrides"],
    ["GET", "notes"],
    ["POST", "datasets"],
    ["POST", "datasets/lilly"],
    ["POST", "runs"],
    ["POST", "runs/abc123/scenario"],
    ["POST", "runs/abc123/submit"],
    ["POST", "overrides"],
    ["POST", "notes"],
    ["DELETE", "overrides/o-9"],
  ])("allows %s /%s", (method, path) => {
    expect(isAllowed(method, path.split("/"))).toBe(true);
  });

  it.each([
    ["GET", "metrics"],
    ["GET", "healthz"],
    ["GET", "ready"],
    ["GET", "llm/status"],
    ["GET", "evidence"],
    ["GET", "docs"],
    ["GET", "openapi.json"],
    ["GET", "runs"],
    ["GET", "runs/abc/export.xlsx"],
    ["GET", "runs/abc/commentary"],
    ["POST", "runs/abc/commentary"],
    ["POST", "health"],
    ["POST", "metrics"],
    ["DELETE", "overrides"],
    ["DELETE", "runs/abc"],
    ["DELETE", "notes/1"],
    ["PUT", "runs"],
    ["GET", "runs/abc/../metrics"],
    ["GET", "runs/ab c/headline"],
    ["GET", "runs/abc/headline/extra"],
  ])("blocks %s /%s", (method, path) => {
    expect(isAllowed(method, path.split("/"))).toBe(false);
  });
});

describe("proxy route", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ status: "ok", version: "0.3.0", storage: "/app/results/api" }), {
        headers: { "content-type": "application/json" },
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  const ctx = (path: string) => ({ params: Promise.resolve({ path: path.split("/") }) });
  const req = (path: string, init?: RequestInit) => new Request(`http://web/engine/${path}`, init);

  it("answers 404 for a blocked path without calling the engine", async () => {
    const response = await GET(req("metrics"), ctx("metrics"));
    expect(response.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers 404 for a blocked method on an allowed path", async () => {
    const response = await DELETE(req("runs/abc", { method: "DELETE" }), ctx("runs/abc"));
    expect(response.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("forwards an allowed request", async () => {
    const response = await GET(req("runs/abc"), ctx("runs/abc"));
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("health returns only the status, never the engine's storage path", async () => {
    const response = await GET(req("health"), ctx("health"));
    expect(await response.json()).toEqual({ status: "ok" });
  });

  it("rejects a body larger than the cap with 413 and does not forward it", async () => {
    const big = new Uint8Array(MAX_BODY_BYTES + 1);
    const response = await POST(
      req("datasets", { method: "POST", body: big, headers: { "content-type": "application/octet-stream" } }),
      ctx("datasets"),
    );
    expect(response.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
