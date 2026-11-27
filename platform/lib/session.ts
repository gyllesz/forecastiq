// Loads one session from the engine: the monthly run at the latest month in the data and the
// brand bundle for the selected brand. The engine's workbook route is POST /datasets/lilly: it
// reads the three monthly files the engine holds and runs the full analysis on them.
import type {
  Adjustments,
  Arrived,
  Change,
  Customers,
  CustomersResponse,
  Dataset,
  Drivers,
  Headline,
  Miss,
  Note,
  Override,
  Phasing,
  RunStatus,
  Scenario,
  Submission,
} from "./contract";
import { Engine, poll, type Res } from "./engine";
import { addMonths } from "./format";
import { browserStore, recall, remember, runKey, type RunStore } from "./runcache";
import { NO_FORECAST, NO_STOCK } from "./rules";
import type { RunFactor } from "./events";

async function limited<T>(tasks: (() => Promise<T>)[], size = 6) {
  const results: T[] = new Array(tasks.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, tasks.length) }, async () => {
      while (next < tasks.length) {
        const i = next++;
        results[i] = await tasks[i]();
      }
    }),
  );
  return results;
}

export interface MonthlySession {
  dataset: Dataset;
  run: RunStatus;
  asOf: string;
  asOfSupported: boolean;
  previousRunId?: string;
  previousAsOf?: string;
  headline: Res<Headline>;
  phasing: Res<Phasing>;
  arrived: Res<Arrived[]>;
  latestMiss: Record<string, Res<Miss>>;
  /** The as-of month and the three before it, per brand with wholesaler data: "usual" for the Snapshot. */
  recentMiss: Record<string, Record<string, Res<Miss>>>;
  submissions: Res<Submission[]>;
}

// Datasets the app has loaded, by id, so an upload step can hand over just the id.
const datasets = new Map<string, Dataset>();
export function rememberDataset(ds: Dataset) {
  datasets.set(ds.id, ds);
}
export function knownDataset(id: string) {
  return datasets.get(id);
}
/** The engine's own route for its three monthly workbooks (named by the engine's API). */
export const WORKBOOK_ROUTE = "/datasets/lilly";
/** True for the engine's workbook dataset, which carries per-customer and weekly reads. */
export const isWorkbookDataset = (ds: Dataset) => ds.source === "lilly" || ds.source === "workbooks" || !!ds.lilly_sources;

/**
 * The dataset behind an id from the upload step. The engine has no read for a dataset by id, so:
 * a known id is used as is; an id the engine treats as its workbooks is loaded again (same
 * files, so the same runs are reused); any other upload is described from a run on it.
 */
export async function datasetFor(engine: Engine, id: string, signal?: AbortSignal): Promise<Dataset> {
  const known = knownDataset(id);
  if (known) return known;
  const observed = await engine.get<unknown>(`/datasets/${id}/observed`, undefined, signal);
  if (observed.state === "ok") return loadDataset(engine, signal);
  const { run } = await startRun(engine, { dataset_id: id }, { frequency: "monthly", signal, store: browserStore(), keyBody: { dataset: id } });
  const skips = (run as RunStatus & { skips?: { product: string }[] }).skips ?? [];
  const products = [...new Set([...(run.forecast ?? []).map((r) => r.product), ...skips.map((s) => s.product)])].sort();
  const dates = (run.backtest ?? []).map((r) => r.date.slice(0, 7)).sort();
  const end = run.latest_actual_month ?? dates.at(-1);
  if (!products.length || !end) throw new Error("The engine could not forecast these files.");
  const ds: Dataset = { id, frequency: "monthly", products, date_range: { start: `${dates[0] ?? end}-01`, end: `${end}-01` }, assumptions: [] };
  rememberDataset(ds);
  return ds;
}

export async function loadDataset(engine: Engine, signal?: AbortSignal) {
  const res = await engine.post<Dataset>(
    WORKBOOK_ROUTE,
    { frequency: "monthly" },
    undefined,
    signal,
  );
  if (res.state !== "ok")
    throw new Error(
      res.state === "error" || res.state === "unavailable"
        ? res.detail
        : "The files could not be loaded.",
    );
  rememberDataset(res.data);
  return res.data;
}

export interface StartOptions {
  frequency: "monthly" | "weekly";
  signal?: AbortSignal;
  onTick?: (s: number) => void;
  /** "reusing" (a finished run was found), "starting" (asking the engine), "running" (waiting). */
  onStep?: (step: "reusing" | "starting" | "running") => void;
  store?: RunStore;
  /**
   * What identifies the run for the session cache. The engine mints a new dataset id on every
   * dataset request, so the key is the request (source, brands, frequency, as_of, settings).
   */
  keyBody?: Record<string, unknown>;
}

/**
 * A finished run is reused: first the id remembered for this session, then the engine's own
 * reuse of identical data and settings, and only then a new run.
 */
export async function startRun(engine: Engine, body: Record<string, unknown>, options: StartOptions) {
  const { signal, onTick, onStep, frequency } = options;
  const store = engine.mode === "live" ? options.store : undefined;
  const key = runKey(options.keyBody ?? body, frequency);
  const known = recall(store, key);
  if (known) {
    onStep?.("reusing");
    const res = await engine.get<RunStatus>(`/runs/${known}`, undefined, signal);
    if (res.state === "ok" && res.data.status === "completed")
      return { run: res.data, supported: true, reused: true };
  }
  onStep?.("starting");
  let supported = true;
  let res = await engine.post<RunStatus>("/runs", body, undefined, signal);
  if (res.state === "error" && /as_of/.test(res.detail)) {
    // Engine without contract v2 section 1: run on all data and say so.
    supported = false;
    const rest = { ...body };
    delete rest.as_of;
    res = await engine.post<RunStatus>("/runs", rest, undefined, signal);
  }
  if (res.state !== "ok")
    throw new Error(
      res.state === "error" || res.state === "unavailable"
        ? res.detail
        : "The run could not be started.",
    );
  const reused = res.data.reused === true;
  onStep?.("running");
  const run = await poll<RunStatus>(
    engine,
    `/runs/${res.data.id}`,
    signal,
    onTick,
  );
  if (supported) remember(store, key, run.id);
  return { run, supported, reused };
}

export type LoadStep = "reusing" | "starting" | "running" | "reading" | "misses";

export interface LoadOptions {
  signal?: AbortSignal;
  onTick?: (s: number) => void;
  onStep?: (step: LoadStep) => void;
}

export async function loadMonthly(
  engine: Engine,
  dataset: Dataset,
  asOf: string,
  previous: { runId: string; asOf: string } | undefined,
  options: LoadOptions = {},
): Promise<MonthlySession> {
  const { signal, onStep } = options;
  const { run, supported } = await startRun(
    engine,
    { dataset_id: dataset.id, as_of: asOf },
    {
      frequency: "monthly",
      signal,
      onTick: options.onTick,
      onStep,
      store: browserStore(),
      keyBody: { dataset: dataset.id, brands: null, as_of: asOf },
    },
  );
  onStep?.("reading");
  const effective =
    run.as_of ??
    run.latest_actual_month ??
    (supported ? asOf : dataset.date_range.end.slice(0, 7));
  const [headline, phasing, arrived, submissions] = await Promise.all([
    engine.get<Headline>(`/runs/${run.id}/headline`, undefined, signal),
    engine.get<Phasing>(`/runs/${run.id}/phasing`, { annual_total: 100 }, signal),
    engine.get<Arrived[]>(
      `/runs/${run.id}/arrived`,
      previous ? { previous_run_id: previous.runId } : undefined,
      signal,
    ),
    engine.get<Submission[]>("/submissions", undefined, signal),
  ]);
  onStep?.("misses");
  const misses = await limited(
    dataset.products.map(
      (product) => () =>
        engine.get<Miss>(
          `/runs/${run.id}/miss`,
          { month: effective, product },
          signal,
        ),
    ),
  );
  const latestMiss = Object.fromEntries(dataset.products.map((p, i) => [p, misses[i]]));
  // "Usual" pharmacy sales and stock days need the three months before, for brands that have them.
  const channel = dataset.products.filter((p) => {
    const m = latestMiss[p];
    return m?.state === "ok" && m.data.channel_data;
  });
  const prior = [3, 2, 1].map((k) => addMonths(effective, -k));
  const priorTasks = channel.flatMap((product) =>
    prior.map((month) => () => engine.get<Miss>(`/runs/${run.id}/miss`, { month, product }, signal)),
  );
  const priorRes = await limited(priorTasks);
  const recentMiss: Record<string, Record<string, Res<Miss>>> = Object.fromEntries(
    dataset.products.map((p) => [p, { [effective]: latestMiss[p] }]),
  );
  channel.forEach((product, i) => prior.forEach((month, k) => (recentMiss[product][month] = priorRes[i * 3 + k])));
  return {
    dataset,
    run,
    asOf: effective,
    asOfSupported: supported,
    previousRunId: previous?.runId,
    previousAsOf: previous?.asOf,
    headline,
    phasing,
    arrived,
    latestMiss,
    recentMiss,
    submissions,
  };
}

/** Brands the engine could not forecast: no 12-month split, no calendar patterns. */
export function hasForecast(session: MonthlySession, product: string) {
  if (session.phasing.state !== "ok") return true; // unknown: let the tabs say what is pending
  if (session.phasing.data.skips?.some((s) => s.product === product)) return false;
  return session.phasing.data.products.some((p) => p.product === product);
}

/** Brands with no wholesaler stock data: the engine's miss says so (channel_data false). */
export function hasChannel(session: MonthlySession, product: string) {
  const m = session.latestMiss[product];
  return !(m?.state === "ok" && !m.data.channel_data);
}

export interface BrandBundle {
  product: string;
  runId: string;
  miss: Record<string, Res<Miss>>;
  drivers: Res<Drivers>;
  adjustments: Res<Adjustments>;
  scenario: Res<Scenario>;
  changes: Res<Change[]>;
  overrides: Res<Override[]>;
  notes: Res<Note[]>;
}

/**
 * The change log against the latest submitted version. A version holds Alex's factors and its
 * numbers include them, so the engine compares it with today's split with today's factors.
 */
export function loadChanges(engine: Engine, session: MonthlySession, factors: RunFactor[], signal?: AbortSignal): Promise<Res<Change[]>> {
  // The engine answers 404 until something is submitted; skip the call then.
  if (session.submissions.state === "ok" && session.submissions.data.length === 0) return Promise.resolve({ state: "ok", data: [] });
  return engine.get<Change[]>(
    `/runs/${session.run.id}/changes`,
    { against: "latest", factors: factors.length ? encodeURIComponent(JSON.stringify(factors)) : undefined },
    signal,
  );
}

export async function loadBrand(
  engine: Engine,
  session: MonthlySession,
  product: string,
  signal?: AbortSignal,
  factors: RunFactor[] = [],
): Promise<BrandBundle> {
  const runId = session.run.id;
  const year = session.asOf.slice(0, 4);
  const months: string[] = [];
  for (let m = `${year}-01`; m <= session.asOf; m = addMonths(m, 1))
    months.push(m);
  // Brands known to have no stock data or no forecast would only answer 409 (a red console line).
  const forecast = hasForecast(session, product);
  const channel = hasChannel(session, product);
  const skipped = <T>(detail: string): Promise<Res<T>> => Promise.resolve({ state: "unavailable", detail });
  // Months already read for the Snapshot are reused, not asked for again.
  const missTasks = months.map(
    (month) => () =>
      session.recentMiss[product]?.[month]
        ? Promise.resolve(session.recentMiss[product][month])
        : engine.get<Miss>(`/runs/${runId}/miss`, { month, product }, signal),
  );
  const [missList, drivers, adjustments, scenario, changes, overrides, notes] =
    await Promise.all([
      limited(missTasks),
      channel ? engine.get<Drivers>(`/runs/${runId}/drivers`, { product }, signal) : skipped<Drivers>(NO_STOCK),
      forecast ? engine.get<Adjustments>(`/runs/${runId}/adjustments`, { product }, signal) : skipped<Adjustments>(NO_FORECAST),
      channel && forecast
        ? engine.post<Scenario>(`/runs/${runId}/scenario`, { annual_total: 100, product, target_cover_weeks: 4 }, undefined, signal)
        : skipped<Scenario>(forecast ? NO_STOCK : NO_FORECAST),
      loadChanges(engine, session, factors, signal),
      engine.get<Override[]>("/overrides", { product }, signal),
      engine.get<Note[]>("/notes", { product }, signal),
    ]);
  return {
    product,
    runId,
    miss: Object.fromEntries(months.map((m, i) => [m, missList[i]])),
    drivers,
    adjustments,
    scenario,
    changes,
    overrides,
    notes,
  };
}

export interface WeeklyBundle {
  product: string;
  asOf: string;
  dataset: Dataset;
  run: RunStatus;
  asOfSupported: boolean;
  adjustments: Res<Adjustments>;
  customers: Res<Customers>;
  headline: Res<Headline>;
}

export function normaliseCustomers(r: CustomersResponse, product: string): Customers {
  const p = r.products.find((x) => x.product === product) ?? r.products[0];
  return {
    dataset_id: r.dataset_id,
    product,
    note: r.note,
    customers: (p?.customers ?? []).map((c) => ({
      customer: c.customer,
      rhythm: c.rhythm,
      weeks: p.weeks.map((week, i) => ({ week, orders: c.orders[i] ?? 0 })),
    })),
  };
}

export async function reloadSessionParts(engine: Engine, session: MonthlySession): Promise<MonthlySession> {
  const [phasing, submissions] = await Promise.all([
    engine.get<Phasing>(`/runs/${session.run.id}/phasing`, { annual_total: 100 }),
    engine.get<Submission[]>("/submissions"),
  ]);
  return { ...session, phasing, submissions };
}

export const WEEKLY_RUN = {
  horizon: 12,
  min_train: 104,
  model_set: "fast",
  models: ["calendar_ridge"],
  rank_metric: "wape",
  step: 12,
};

export async function loadWeekly(
  engine: Engine,
  product: string,
  asOf: string,
  options: LoadOptions = {},
): Promise<WeeklyBundle> {
  const { signal } = options;
  const ds = await engine.post<Dataset>(
    WORKBOOK_ROUTE,
    { brands: [product], frequency: "weekly" },
    undefined,
    signal,
  );
  if (ds.state === "pending")
    throw new Error("No saved weekly run for this brand.");
  if (ds.state !== "ok")
    throw new Error(
      ds.state === "error" || ds.state === "unavailable"
        ? ds.detail
        : "Weekly orders could not be loaded.",
    );
  const { run, supported } = await startRun(
    engine,
    { ...WEEKLY_RUN, as_of: asOf, dataset_id: ds.data.id },
    {
      frequency: "weekly",
      signal,
      onTick: options.onTick,
      onStep: options.onStep,
      store: browserStore(),
      keyBody: { ...WEEKLY_RUN, dataset: "workbooks", brands: [product], as_of: asOf },
    },
  );
  const [adjustments, customers, headline] = await Promise.all([
    engine.get<Adjustments>(`/runs/${run.id}/adjustments`, { product }, signal),
    engine
      .get<CustomersResponse>(`/datasets/${ds.data.id}/customers`, { as_of: asOf, product }, signal)
      .then((r) => (r.state === "ok" ? { state: "ok" as const, data: normaliseCustomers(r.data, product) } : r)),
    engine.get<Headline>(`/runs/${run.id}/headline`, { product }, signal),
  ]);
  return {
    product,
    asOf: run.as_of ?? asOf,
    dataset: ds.data,
    run,
    asOfSupported: supported,
    adjustments,
    customers,
    headline,
  };
}
