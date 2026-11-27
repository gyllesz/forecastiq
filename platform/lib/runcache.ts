// A finished run is reused, not recomputed: the engine does it for identical data and settings,
// and the app remembers run ids for the browser session per (dataset, as_of, frequency).
import { canonicalBody } from "./key";

export interface RunStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function runKey(body: Record<string, unknown>, frequency: "monthly" | "weekly") {
  return `forecastiq-run|${frequency}|${canonicalBody(body)}`;
}

/** sessionStorage when the browser allows it, nothing otherwise. */
export function browserStore(): RunStore | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.sessionStorage;
  } catch {
    return undefined;
  }
}

export function recall(store: RunStore | undefined, key: string) {
  try {
    return store?.getItem(key) ?? null;
  } catch {
    return null;
  }
}
export function remember(store: RunStore | undefined, key: string, id: string) {
  try {
    store?.setItem(key, id);
  } catch {
    /* storage unavailable: the engine's own reuse still applies */
  }
}
