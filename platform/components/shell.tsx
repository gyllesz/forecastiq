"use client";
import { useEffect, useState } from "react";
import type { Engine } from "@/lib/engine";
import type { MonthlySession } from "@/lib/session";
import { monthLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Btn, moveFocus } from "./kit";

export type Conn =
  | { kind: "connecting" }
  | { kind: "live"; engine: Engine }
  | { kind: "snapshot"; engine: Engine; capturedAt: string }
  /** The engine answered earlier and has stopped: what is on screen stays, nothing can be saved. */
  | { kind: "stopped"; engine: Engine }
  | { kind: "down" };

/** The four steps, in the order Alex works each month. */
export const TABS: [number, string][] = [
  [1, "Upload"],
  [2, "Snapshot"],
  [3, "Plan"],
  [4, "Report"],
];

export interface Busy {
  label: string;
  seconds: number;
}

export function TopBar(props: {
  conn: Conn;
  session: MonthlySession | null;
  busy: Busy | null;
  /** "Actuals to <month>" shows on Snapshot, Plan and Report, not on Upload. */
  showAsOf: boolean;
  onRetry: () => void;
  onUseSaved: () => void;
}) {
  const { conn, busy } = props;
  const bg = conn.kind === "down" || conn.kind === "stopped" ? "bg-down-bar" : "bg-top";
  return (
    <header className={cn("flex flex-col gap-2 px-4 py-3 text-top-fg desk:px-5", bg)} data-testid="topbar" data-state={busy ? "running" : conn.kind}>
      <div className="flex min-h-11 flex-wrap items-center gap-x-4 gap-y-2">
        <h1 className="mr-auto text-lead font-extrabold tracking-[0.04em]">FORECASTIQ</h1>
        <Status {...props} />
        {conn.kind === "down" && (
          <Btn variant="light" onClick={props.onRetry}>
            Retry
          </Btn>
        )}
      </div>
      {conn.kind === "stopped" && (
        <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 text-small text-top-cream" data-testid="engine-stopped">
          <b className="text-white">Engine stopped</b>
          <span>Nothing new can be saved. What is on screen is unchanged.</span>
          <span className="flex gap-2">
            <Btn variant="light" onClick={props.onRetry} data-testid="engine-retry">
              Retry
            </Btn>
            <Btn variant="light" onClick={props.onUseSaved} data-testid="use-saved">
              Use saved data
            </Btn>
          </span>
        </div>
      )}
    </header>
  );
}

function Status({ conn, session, busy, showAsOf }: { conn: Conn; session: MonthlySession | null; busy: Busy | null; showAsOf: boolean }) {
  const meta = "text-small text-top-meta";
  if (busy)
    return (
      <span className={meta} role="status" data-testid="busy">
        {busy.label}
        {busy.seconds ? `, ${busy.seconds} s` : ""}
      </span>
    );
  if (conn.kind === "down")
    return (
      <span className={cn(meta, "text-top-cream")} role="status">
        Engine not reachable, no saved data
      </span>
    );
  if (conn.kind === "connecting") return <Waking />;
  if (conn.kind === "stopped") return null;
  return (
    <span className={cn(meta, "inline-flex flex-wrap items-center gap-x-3 gap-y-1")} role="status">
      {session && showAsOf && (
        <span data-testid="as-of">
          Actuals to <b className="font-semibold text-top-fg">{monthLabel(session.asOf)}</b>
        </span>
      )}
      {conn.kind === "snapshot" && (
        <span className="text-top-cream" data-testid="saved">
          Saved data, read only
        </span>
      )}
    </span>
  );
}

export function Tabs({ tab, ready, onTab }: { tab: number; ready: boolean; onTab: (n: number) => void }) {
  return (
    <nav aria-label="Steps" className="sticky top-0 z-30 bg-panel desk:px-2">
      <ul className="grid grid-cols-4 desk:flex" onKeyDown={moveFocus}>
        {TABS.map(([n, label]) => (
          <li key={n}>
            <button
              type="button"
              aria-current={tab === n ? "page" : undefined}
              disabled={n > 1 && !ready}
              onClick={() => onTab(n)}
              className={cn(
                "min-h-11 w-full px-1 text-small font-semibold whitespace-nowrap disabled:cursor-not-allowed desk:px-5.5",
                tab === n ? "text-ink shadow-[inset_0_-2px_0_var(--ink)]" : "text-muted-ink enabled:hover:text-ink",
              )}
            >
              {label}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Shown only when connecting takes a while: a cloud engine that was asleep is waking. */
function Waking() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setShow(true), 3000);
    return () => clearTimeout(id);
  }, []);
  if (!show) return null;
  return (
    <span className="text-small text-top-meta" role="status" data-testid="waking">
      Starting the forecast engine, up to a minute
    </span>
  );
}
