// What the public web proxy may forward to the engine. The engine has no authentication, so
// the proxy is its only gate: anything the UI does not call (metrics, docs, language-model
// status, run export, commentary, deleting runs) answers 404 here.

export const MAX_BODY_BYTES = 20 * 1024 * 1024; // matches the Ingress body limit

const ID = "[A-Za-z0-9_-]+";
const RULES: [string, RegExp][] = [
  ["GET", /^health$/],
  ["GET", new RegExp(`^runs/${ID}$`)],
  ["GET", new RegExp(`^runs/${ID}/(headline|phasing|arrived|miss|changes|drivers|adjustments)$`)],
  ["GET", new RegExp(`^datasets/${ID}/(observed|customers)$`)],
  ["GET", /^(submissions|overrides|notes)$/],
  ["POST", /^(datasets|datasets\/lilly|runs|overrides|notes)$/],
  ["POST", new RegExp(`^runs/${ID}/(scenario|submit)$`)],
  ["DELETE", new RegExp(`^overrides/${ID}$`)],
];

export function isAllowed(method: string, segments: string[]): boolean {
  const path = segments.join("/");
  return RULES.some(([m, pattern]) => m === method && pattern.test(path));
}
