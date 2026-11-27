import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/engine/[...path]/route";

const KEY = "s".repeat(48);
const fetchMock = vi.fn();
const ctx = (path: string) => ({ params: Promise.resolve({ path: path.split("/") }) });
const req = (path: string, init?: RequestInit) => new Request(`http://web/engine/${path}`, init);
const sentHeaders = () => new Headers(fetchMock.mock.calls[0][1].headers);

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  fetchMock.mockImplementation(
    async () =>
      new Response(JSON.stringify({ ok: true }), {
        headers: { "content-type": "application/json", "x-engine-key": "echoed-by-a-bad-engine" },
      }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("engine shared key", () => {
  it("adds X-Engine-Key to a forwarded GET when ENGINE_SHARED_KEY is set", async () => {
    vi.stubEnv("ENGINE_SHARED_KEY", KEY);
    await GET(req("runs/abc"), ctx("runs/abc"));
    expect(sentHeaders().get("x-engine-key")).toBe(KEY);
  });

  it("adds it to a forwarded POST and keeps the content type", async () => {
    vi.stubEnv("ENGINE_SHARED_KEY", KEY);
    await POST(
      req("runs", { method: "POST", body: "{}", headers: { "content-type": "application/json" } }),
      ctx("runs"),
    );
    expect(sentHeaders().get("x-engine-key")).toBe(KEY);
    expect(sentHeaders().get("content-type")).toBe("application/json");
  });

  it("sends no key header when ENGINE_SHARED_KEY is unset or empty", async () => {
    vi.stubEnv("ENGINE_SHARED_KEY", "");
    await GET(req("runs/abc"), ctx("runs/abc"));
    expect(sentHeaders().has("x-engine-key")).toBe(false);
  });

  it("never lets a client-supplied X-Engine-Key through when no key is configured", async () => {
    vi.stubEnv("ENGINE_SHARED_KEY", "");
    await GET(req("runs/abc", { headers: { "x-engine-key": "attacker" } }), ctx("runs/abc"));
    expect(sentHeaders().has("x-engine-key")).toBe(false);
  });

  it("never returns the key to the browser, even if the engine echoes a header", async () => {
    vi.stubEnv("ENGINE_SHARED_KEY", KEY);
    const response = await GET(req("runs/abc"), ctx("runs/abc"));
    expect(response.headers.get("x-engine-key")).toBeNull();
    expect(await response.text()).not.toContain(KEY);
  });

  it("does not leak the key in the error body when the engine is down", async () => {
    vi.stubEnv("ENGINE_SHARED_KEY", KEY);
    fetchMock.mockRejectedValueOnce(new Error(`connect failed with ${KEY}`));
    const response = await GET(req("runs/abc"), ctx("runs/abc"));
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain(KEY);
  });
});
