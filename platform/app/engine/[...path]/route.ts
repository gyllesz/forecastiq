// Server-side proxy to the forecasting engine. The engine has no authentication, so
// ENGINE_URL must point at this computer unless ENGINE_ALLOW_REMOTE=1 (see lib/engine-url.ts).
import { engineBase } from "@/lib/engine-url";
import { isAllowed, MAX_BODY_BYTES } from "@/lib/engine-policy";

async function forward(
  request: Request,
  ctx: { params: Promise<{ path: string[] }> },
) {
  const { path } = await ctx.params;
  if (!isAllowed(request.method, path))
    return Response.json({ detail: "Not found" }, { status: 404 });
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES)
    return Response.json({ detail: "Request too large" }, { status: 413 });
  let base: string;
  try {
    base = engineBase();
  } catch (error) {
    return Response.json({ detail: (error as Error).message }, { status: 500 });
  }
  const search = new URL(request.url).search;
  const target = `${base}/${path.map(encodeURIComponent).join("/")}${search}`;
  const body =
    request.method === "GET" || request.method === "HEAD"
      ? undefined
      : await request.arrayBuffer();
  if (body && body.byteLength > MAX_BODY_BYTES)
    return Response.json({ detail: "Request too large" }, { status: 413 });
  let response: Response;
  try {
    response = await fetch(target, {
      method: request.method,
      headers: body
        ? {
            "Content-Type":
              request.headers.get("content-type") ?? "application/json",
          }
        : undefined,
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(170000),
    });
  } catch {
    // Health answers 200 so an absent engine is a state, not a console error.
    if (path.join("/") === "health")
      return Response.json({ status: "unreachable" });
    return Response.json(
      { detail: "The forecast engine is not responding." },
      { status: 502 },
    );
  }
  if (path.join("/") === "health" && response.ok) {
    // The engine's own health reply names its storage folder; the public side gets only the status.
    const parsed = (await response.json().catch(() => ({}))) as { status?: string };
    return Response.json({ status: parsed.status ?? "error" });
  }
  const headers = new Headers();
  for (const name of ["content-type", "content-disposition"]) {
    const value = response.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(response.body, { status: response.status, headers });
}

export const dynamic = "force-dynamic";
export const GET = forward;
export const POST = forward;
export const DELETE = forward;
