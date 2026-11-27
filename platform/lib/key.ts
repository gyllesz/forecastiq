// One request key shared by the snapshot reader, the fixture engine and scripts/build_fixtures.py:
// "METHOD /path?a=1&b=2 {sorted JSON body}".

export type Query = Record<string, string | number | undefined>;

export function queryString(query: Query = {}) {
  const parts = Object.keys(query)
    .filter((k) => query[k] !== undefined && query[k] !== "")
    .sort()
    .map((k) => `${k}=${query[k]}`);
  return parts.length ? `?${parts.join("&")}` : "";
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value as object)
        .sort()
        .map((k) => [k, sorted((value as Record<string, unknown>)[k])]),
    );
  return value;
}

export function canonicalBody(body: unknown) {
  return JSON.stringify(sorted(body));
}

export function requestKey(
  method: string,
  path: string,
  query?: Query,
  body?: unknown,
) {
  const b = body === undefined ? "" : ` ${canonicalBody(body)}`;
  return `${method} ${path}${queryString(query)}${b}`;
}
