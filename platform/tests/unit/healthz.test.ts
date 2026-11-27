import { describe, expect, it } from "vitest";
import { GET } from "@/app/healthz/route";

describe("healthz", () => {
  it("answers ok without calling the engine", async () => {
    const response = GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
  });
});
