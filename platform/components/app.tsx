"use client";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { trendGuard } from "@/lib/guard";
import { connect, engineHealthy, Engine, type Res } from "@/lib/engine";
import {
  hasChannel,
  hasForecast,
  datasetFor,
  loadBrand,
  loadChanges,
  loadDataset,
  loadMonthly,
  reloadSessionParts,
  type BrandBundle,
  type LoadStep,
  type MonthlySession,
} from "@/lib/session";
import { monthLabel } from "@/lib/format";
import type { Cover } from "@/lib/monthly";
import { niceRound } from "@/lib/simple";
import { brandPrice, mixFor, type MixFile, type MixRow } from "@/lib/mix";
import { readEventStore, runFactors, type AnalystEvent, type EventStore, type RunFactor } from "@/lib/events";
import type { Dataset } from "@/lib/contract";
import { TopBar, Tabs, type Busy, type Conn } from "./shell";
import { EngineContext } from "./engine-context";
import { UploadStep } from "./steps/upload";
import { SnapshotStep } from "./steps/snapshot";
import { PlanStep } from "./steps/plan";
import { ReportStep } from "./steps/report";

/** The brand shown first when the data has it; otherwise the first brand in the data. */
export const DEFAULT_BRAND = "BRAND-A";

export interface Prefs {
  /** Kept for saved preferences from earlier builds; the plan is always the forecast total now. */
  plans: Record<string, number>;
  /** Net price per unit for each product (SKU). Empty until Alex enters them: the files hold units only. */
  prices: Record<string, number>;
  threshold: number;
}
const DEFAULT_PREFS: Prefs = { plans: {}, prices: {}, threshold: 20 };
// A new key: older builds saved a default price of 100 that must not come back.
const PREFS_KEY = "forecastiq-prefs-v2";
const EVENTS_KEY = "forecastiq-events-v1";

function readEvents(): EventStore {
  try { return readEventStore(typeof window === "undefined" ? null : localStorage.getItem(EVENTS_KEY)); }
  catch { return {}; }
}

const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

function readPrefs(): Prefs {
  if (typeof window === "undefined") return DEFAULT_PREFS;
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "null") as Partial<Prefs> | null;
    if (!saved) return DEFAULT_PREFS;
    return {
      plans: Object.fromEntries(Object.entries(saved.plans ?? {}).filter(([, v]) => positive(v))),
      prices: Object.fromEntries(Object.entries(saved.prices ?? {}).filter(([, v]) => positive(v))),
      threshold: positive(saved.threshold) ? saved.threshold : DEFAULT_PREFS.threshold,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

function usePrefs() {
  const [prefs, setPrefs] = useState<Prefs>(readPrefs);
  const update = useCallback((patch: Partial<Prefs>) => {
    setPrefs((p) => {
      const next = { ...p, ...patch };
      try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      } catch {
        /* storage unavailable */
      }
      return next;
    });
  }, []);
  return [prefs, update] as const;
}

export interface Ctx {
  engine: Engine;
  mode: "live" | "snapshot";
  /** Engine writes are unavailable. Local analyst scenarios still work. */
  readOnly: boolean;
  session: MonthlySession;
  bundle: BrandBundle | null;
  brand: string;
  forecast: boolean;
  channel: boolean;
  prefs: Prefs;
  setPrefs: (p: Partial<Prefs>) => void;
  /** The brand's products and their share of recent orders. */
  mix: MixRow[];
  /** The brand's price per unit, weighted by product mix; null until every product has a price. */
  price: number | null;
  events: AnalystEvent[];
  setEvents: (events: AnalystEvent[]) => boolean;
  /** Every factor of this run, on and off, across brands: a submitted version records them. */
  runFactors: RunFactor[];
  plan: number;
  planEdited: boolean;
  /** Stocking what-if for the split; the Plan shows it as a sentence, so it stays "model". */
  cover: Cover;
  setCover: (c: Cover) => void;
  planView: "months" | "weeks";
  setPlanView: (v: "months" | "weeks") => void;
  /** What the upload left out (for example orders only), shown on Snapshot. */
  notes: string[];
  reloadBrand: () => Promise<void>;
  /** Switches the whole page to another brand. */
  chooseBrand: (brand: string) => void;
  goTo: (tab: number) => void;
  busy: boolean;
}

/** What the top bar says while a run is made: one busy text with the seconds it has taken. */
const BUSY_LABEL: Record<LoadStep, string> = {
  reusing: "Forecasting",
  starting: "Forecasting",
  running: "Forecasting",
  reading: "Forecasting",
  misses: "Forecasting",
};

export function App() {
  const [conn, setConn] = useState<Conn>({ kind: "connecting" });
  const [session, setSession] = useState<MonthlySession | null>(null);
  const [brand, setBrand] = useState(DEFAULT_BRAND);
  const [loaded, setLoaded] = useState<BrandBundle | null>(null);
  const [tab, setTab] = useState(1);
  const [planView, setPlanView] = useState<"months" | "weeks">("months");
  const [uploadNotes, setUploadNotes] = useState<string[]>([]);
  const lastDataset = useRef<Dataset | null>(null);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [error, setError] = useState("");
  const [cover, setCover] = useState<Cover>("model");
  const [prefs, setPrefs] = usePrefs();
  const [mixFile, setMixFile] = useState<MixFile | null>(null);
  useEffect(() => {
    fetch("/sku-mix.json")
      .then((r) => (r.ok ? r.json() : null))
      .then(setMixFile)
      .catch(() => setMixFile(null));
  }, []);
  const [eventStore, setEventStore] = useState<EventStore>(readEvents);
  const abort = useRef<AbortController | null>(null);
  const checking = useRef(false);

  const engine = conn.kind === "live" || conn.kind === "snapshot" || conn.kind === "stopped" ? conn.engine : null;

  // The engine is checked every 10 s and whenever a call to it fails; two misses in a row mean stopped.
  const checkEngine = useCallback(async () => {
    if (checking.current) return;
    checking.current = true;
    try {
      let healthy = await engineHealthy(6000);
      if (!healthy) {
        await new Promise((r) => setTimeout(r, 1500));
        healthy = await engineHealthy(6000);
      }
      if (!healthy) setConn((c) => (c.kind === "live" ? { kind: "stopped", engine: c.engine } : c));
    } finally {
      checking.current = false;
    }
  }, []);

  // The busy text counts the seconds itself, from the moment the upload starts the forecast.
  const isBusy = !!busy;
  useEffect(() => {
    if (!isBusy) return;
    const id = setInterval(() => setBusy((b) => (b ? { ...b, seconds: b.seconds + 1 } : b)), 1000);
    return () => clearInterval(id);
  }, [isBusy]);
  // The Upload step reports its own reading and building, shown in the same top-bar text.
  const onUploadBusy = useCallback((state: "reading" | "building" | null) => {
    setBusy(state === null ? null : { label: state === "reading" ? "Reading files" : "Forecasting", seconds: 0 });
  }, []);

  const busyNow = useRef(false);
  useEffect(() => {
    busyNow.current = !!busy;
  }, [busy]);
  useEffect(() => {
    if (conn.kind !== "live") return;
    // A run keeps the engine busy; skip the timer then, a failed call still checks at once.
    const id = setInterval(() => !busyNow.current && void checkEngine(), 10000);
    return () => clearInterval(id);
  }, [conn.kind, checkEngine]);

  // Builds the monthly session for a dataset and opens the Snapshot.
  const build = useCallback(async (engine: Engine, dataset: Dataset, signal?: AbortSignal) => {
    // The forecast always stands on the latest month in the data.
    const asOf = dataset.date_range.end.slice(0, 7);
    lastDataset.current = dataset;
    setError("");
    setSession(null);
    setLoaded(null);
    setCover("model");
    try {
      setBusy((b) => ({ label: BUSY_LABEL.starting, seconds: b?.seconds ?? 0 }));
      const s = await loadMonthly(engine, dataset, asOf, undefined, {
        signal,
        onStep: (step) => setBusy((b) => ({ label: BUSY_LABEL[step], seconds: b?.seconds ?? 0 })),
      });
      setBrand((b) => (dataset.products.includes(b) ? b : dataset.products.includes(DEFAULT_BRAND) ? DEFAULT_BRAND : dataset.products[0]));
      setSession(s);
      setTab(2);
      if (typeof window !== "undefined") window.scrollTo({ top: 0 });
    } catch (e) {
      if (!signal?.aborted) setError(e instanceof Error ? e.message : "The forecast could not be loaded.");
    } finally {
      if (!signal?.aborted) setBusy(null);
    }
  }, []);

  /** Connects to the engine (or saved data). `reload` rebuilds the session, for Retry and saved data. */
  const start = useCallback(
    async (saved = false, reload = false) => {
      abort.current?.abort();
      const ctrl = new AbortController();
      abort.current = ctrl;
      setConn({ kind: "connecting" });
      setError("");
      const c = await connect({ saved, onFailure: () => void checkEngine() });
      if (ctrl.signal.aborted) return;
      if (c.kind === "down") {
        setConn({ kind: "down" });
        return;
      }
      setConn(
        c.kind === "live"
          ? { kind: "live", engine: c.engine }
          : { kind: "snapshot", engine: c.engine, capturedAt: c.engine.transport.capturedAt ?? "" },
      );
      if (!reload) {
        setSession(null);
        setLoaded(null);
        setTab(1);
        return;
      }
      try {
        // Saved data only holds the engine's workbooks; a live engine still has an uploaded dataset.
        const dataset = c.kind === "live" && lastDataset.current ? lastDataset.current : await loadDataset(c.engine, ctrl.signal);
        await build(c.engine, dataset, ctrl.signal);
      } catch (e) {
        if (!ctrl.signal.aborted) setError(e instanceof Error ? e.message : "The forecast could not be loaded.");
      }
    },
    [checkEngine, build],
  );

  // The upload step hands over a dataset id and notes on what was left out (shown on Snapshot).
  const onReady = useCallback(
    async (datasetId: string, notes?: string[]) => {
      if (!engine) return;
      abort.current?.abort();
      const ctrl = new AbortController();
      abort.current = ctrl;
      setUploadNotes(notes ?? []);
      setError("");
      try {
        setBusy((b) => ({ label: "Forecasting", seconds: b?.seconds ?? 0 }));
        const dataset = await datasetFor(engine, datasetId, ctrl.signal);
        await build(engine, dataset, ctrl.signal);
      } catch (e) {
        if (!ctrl.signal.aborted) {
          setError(e instanceof Error ? e.message : "The uploaded files could not be read. Try again.");
          setBusy(null);
        }
      }
    },
    [engine, build],
  );

  useEffect(() => {
    // Start once on mount; start() sets state only after awaiting the engine.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void start();
    return () => abort.current?.abort();
  }, [start]);

  // Retry only goes back to the engine; it never switches to saved data on its own.
  const hadSession = !!session;
  const retry = useCallback(async () => {
    if (await engineHealthy(6000)) await start(false, hadSession);
    else setError("The engine is still not responding.");
  }, [start, hadSession]);

  // The brand's readings load whenever the run, the brand or the session's parts change. A newer
  // load makes an older one stale (the cleanup flag), so a quick brand switch never shows old data.
  // Every factor of this run: a submitted version stores them, and the change log compares with them.
  const runId = session?.run.id;
  const factors = useMemo(() => (runId ? runFactors(eventStore, runId) : []), [eventStore, runId]);
  const currentFactors = useEffectEvent(() => factors);
  const factorsKey = JSON.stringify(factors);
  useEffect(() => {
    if (!engine || !session) return;
    let stale = false;
    loadBrand(engine, session, brand, undefined, currentFactors())
      .then((b) => !stale && setLoaded(b))
      .catch((e) => !stale && setError(e instanceof Error ? e.message : "This brand could not be loaded."));
    return () => {
      stale = true;
    };
  }, [engine, session, brand]);
  // A factor switched on or off changes what the submitted version is compared with: re-read the log.
  const factorsSeen = useRef(factorsKey);
  useEffect(() => {
    if (factorsSeen.current === factorsKey || !engine || !session) return;
    factorsSeen.current = factorsKey;
    const ctrl = new AbortController();
    loadChanges(engine, session, currentFactors(), ctrl.signal)
      .then((changes) => !ctrl.signal.aborted && setLoaded((l) => (l && l.runId === session.run.id ? { ...l, changes } : l)))
      .catch(() => undefined);
    return () => ctrl.abort();
  }, [engine, session, factorsKey]);
  const bundle = loaded && session && loaded.runId === session.run.id && loaded.product === brand ? loaded : null;

  const reloadBrand = useCallback(async () => {
    if (!engine || !session) return;
    // Overrides and submissions change the engine's phasing and change log: re-read them.
    setSession(await reloadSessionParts(engine, session));
  }, [engine, session]);

  function chooseBrand(next: string) {
    if (!engine || !session || next === brand) return;
    setBrand(next);
    setError("");
    setCover("model");
  }

  function goTo(n: number) {
    setTab(n);
    if (typeof window !== "undefined") window.scrollTo({ top: 0 });
  }

  // The plan is the served forecast's 12-month total, rounded as a person would say it. There is no
  // separate plan entry in this flow, so a plan saved by an earlier build is not used.
  const planEdited = false;
  const plan = useMemo(() => {
    const p = session?.phasing.state === "ok" ? session.phasing.data.products.find((x) => x.product === brand) : undefined;
    if (!p) return 0;
    const guard = trendGuard(session?.run.forecast ?? [], brand, p.model);
    return niceRound(guard.tripped ? guard.total : p.months.reduce((n, m) => n + m.forecast, 0));
  }, [brand, session]);

  const mix = useMemo(() => mixFor(mixFile, brand, session?.asOf ?? ""), [mixFile, brand, session?.asOf]);
  // A scenario belongs to one forecast and brand; a new run needs a fresh review.
  const eventScope = session ? `${session.run.id}|${brand}` : "";
  function setEvents(events: AnalystEvent[]) {
    const next = { ...eventStore, [eventScope]: events };
    setEventStore(next);
    try { localStorage.setItem(EVENTS_KEY, JSON.stringify(next)); return true; }
    catch { return false; }
  }

  const ctx: Ctx | null =
    engine && session && conn.kind !== "connecting" && conn.kind !== "down"
      ? {
          engine,
          mode: conn.kind === "snapshot" ? "snapshot" : "live",
          readOnly: conn.kind !== "live",
          session,
          bundle,
          brand,
          forecast: hasForecast(session, brand),
          channel: hasChannel(session, brand),
          prefs,
          setPrefs,
          mix,
          price: brandPrice(mix, prefs.prices),
          events: eventStore[eventScope] ?? [],
          setEvents,
          runFactors: factors,
          plan,
          planEdited,
          cover,
          setCover,
          reloadBrand,
          chooseBrand,
          planView,
          setPlanView,
          notes: uploadNotes,
          goTo,
          busy: !!busy,
        }
      : null;

  const live = conn.kind === "live" || conn.kind === "snapshot";
  return (
    <EngineContext.Provider value={live ? engine : null}>
      <div className="mx-auto flex min-h-dvh max-w-screen-2xl flex-col pb-8">
        <TopBar
          conn={conn}
          session={session}
          busy={busy}
          showAsOf={tab !== 1}
          onRetry={retry}
          onUseSaved={() => void start(true, hadSession)}
        />
        <Tabs tab={tab} ready={!!ctx && !busy} onTab={goTo} />
        <main className="flex min-w-0 flex-col gap-3 p-3 desk:gap-4 desk:p-4" aria-busy={!!busy}>
          {error && (
            <p role="alert" className="rounded-md bg-panel p-3 text-small text-destructive">
              {error}
            </p>
          )}
          {session && !session.asOfSupported && (
            <p role="note" className="rounded-md bg-panel p-3 text-small text-muted-ink">
              This engine does not run as of a month yet, so every step uses all months to {monthLabel(session.asOf)}.
            </p>
          )}
          {tab === 1 || !ctx ? (
            live ? <UploadStep onReady={onReady} onBusy={onUploadBusy} /> : <LoadingBody conn={conn} busy={!!busy} />
          ) : tab === 2 ? (
            <SnapshotStep ctx={ctx} />
          ) : tab === 3 ? (
            <PlanStep ctx={ctx} />
          ) : (
            <ReportStep ctx={ctx} />
          )}
        </main>
      </div>
    </EngineContext.Provider>
  );
}

function LoadingBody({ conn, busy }: { conn: Conn; busy: boolean }) {
  if (conn.kind === "down" || busy) return null;
  return (
    <div className="flex flex-col gap-3.5" aria-hidden>
      <div className="h-72 animate-pulse rounded-lg bg-panel" />
      <div className="h-40 animate-pulse rounded-lg bg-panel" />
    </div>
  );
}

export type { Res };
