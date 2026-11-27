// Liveness and readiness for containers: the server answers. No engine call, so a slow or
// absent engine does not get the web pod restarted.
export const dynamic = "force-dynamic";
export function GET() {
  return Response.json({ status: "ok" });
}
