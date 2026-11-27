import { describe, expect, it } from "vitest";
import { engineBase } from "@/lib/engine-url";

describe("engineBase", () => {
  it("defaults to the loopback engine", () => {
    expect(engineBase({})).toBe("http://127.0.0.1:8000");
  });

  it("accepts a loopback ENGINE_URL", () => {
    expect(engineBase({ ENGINE_URL: "http://localhost:8211/x" })).toBe("http://localhost:8211");
  });

  it("refuses a non-loopback host by default", () => {
    expect(() => engineBase({ ENGINE_URL: "http://engine:8000" })).toThrow(
      "ENGINE_URL must be a loopback address",
    );
  });

  it("allows a private service name only when ENGINE_ALLOW_REMOTE is set", () => {
    expect(engineBase({ ENGINE_URL: "http://engine:8000", ENGINE_ALLOW_REMOTE: "1" })).toBe(
      "http://engine:8000",
    );
  });

  it("still rejects a malformed URL when remote hosts are allowed", () => {
    expect(() => engineBase({ ENGINE_URL: "not a url", ENGINE_ALLOW_REMOTE: "1" })).toThrow();
  });

  it("allows only http or https when remote hosts are allowed", () => {
    expect(() => engineBase({ ENGINE_URL: "file:///etc/passwd", ENGINE_ALLOW_REMOTE: "1" })).toThrow();
  });
});
