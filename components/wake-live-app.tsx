"use client";
import { useEffect, useState, type MouseEvent } from "react";

// NEXT_PUBLIC_LIVE_APP points a local build at a stand-in, to preview the wait.
export const LIVE_APP = process.env.NEXT_PUBLIC_LIVE_APP ?? "https://ca-forecastiq-web.thankfulforest-ebc4fe02.newzealandnorth.azurecontainerapps.io";

/**
 * The live app sleeps when idle and takes about 30 s to wake. Opening this page calls its engine
 * health check, which wakes both the website and the engine, so a visitor who reads for a moment
 * usually finds it ready. The answer is not read (no-cors).
 *
 * If it is still waking when clicked, the browser keeps this page on screen until the app answers,
 * so the button itself shows the wait and counts the seconds.
 */
export function TryLive() {
  const [seconds, setSeconds] = useState<number | null>(null);

  useEffect(() => {
    fetch(`${LIVE_APP}/engine/health`, { mode: "no-cors", cache: "no-store" }).catch(() => undefined);
    // Back from the app: the browser may restore this page as it was left, mid-wait.
    const reset = () => setSeconds(null);
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);

  useEffect(() => {
    if (seconds === null) return;
    const id = setTimeout(() => setSeconds(seconds + 1), 1000);
    return () => clearTimeout(id);
  }, [seconds]);

  const onClick = (e: MouseEvent) => {
    // A new tab or window (Cmd, Ctrl, Shift or middle click) leaves this page as it is.
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    setSeconds(0);
  };

  const waiting = seconds !== null;
  return (
    <p className="try">
      <a className="try-btn" href={LIVE_APP} onClick={onClick} aria-busy={waiting}>
        {waiting && <span className="spin" aria-hidden />}
        {waiting ? `Starting the app, ${seconds} s` : "Try it live"}
      </a>
      {/* Announced once to screen readers, without the ticking seconds. */}
      <span role="status" className="visually-hidden">{waiting ? "Starting the app" : ""}</span>
    </p>
  );
}
