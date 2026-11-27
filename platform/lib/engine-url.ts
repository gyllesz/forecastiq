// Where the server-side proxy sends engine requests.
// The engine has no authentication, so by default ENGINE_URL must be a loopback address.
// Containers and Kubernetes reach the engine by service name (http://engine:8000), which is
// not loopback: set ENGINE_ALLOW_REMOTE=1 there, and keep the engine on a private network.

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

export function engineBase(env: Record<string, string | undefined> = process.env): string {
  const url = new URL(env.ENGINE_URL ?? "http://127.0.0.1:8000");
  if (env.ENGINE_ALLOW_REMOTE === "1") {
    if (url.protocol !== "http:" && url.protocol !== "https:")
      throw new Error("ENGINE_URL must be http or https");
    return url.origin;
  }
  if (!LOOPBACK.has(url.hostname)) throw new Error("ENGINE_URL must be a loopback address");
  return url.origin;
}
