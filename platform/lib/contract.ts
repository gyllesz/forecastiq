// Engine response types: design/data-contract/CONTRACT.md (v1) and design/CONTRACT-v2.md.
// Unknown values are null, never 0.

export interface Context {
  run_id: string;
  frequency: "monthly" | "weekly";
  assumptions: string[];
  notices: string[];
}

export interface Dataset {
  id: string;
  source?: string;
  frequency: "monthly" | "weekly";
  products: string[];
  date_range: { start: string; end: string };
  assumptions: string[];
  lilly_sources?: Record<string, { file: string; bytes: number; sha256: string }>;
}

export interface ForecastRow {
  product: string;
  model: string;
  date: string;
  predicted: number;
  lower: number | null;
  upper: number | null;
}
export interface BacktestRow {
  product: string;
  model: string;
  date: string;
  origin: string;
  lead: number;
  actual: number;
  predicted: number;
}
export interface Ranking {
  product: string;
  model: string;
  wape: number;
  rank: number;
  points: number;
  folds: number;
}
export interface RunStatus {
  id: string;
  status: "queued" | "running" | "completed" | "failed";
  error?: string;
  dataset_id: string;
  as_of?: string;
  latest_actual_month?: string;
  frequency?: "monthly" | "weekly";
  forecast?: ForecastRow[];
  backtest?: BacktestRow[];
  ranking?: Ranking[];
  notices?: string[];
  assumptions?: string[];
  /** Engine branch: true when POST /runs returned a finished run with the same data and settings. */
  reused?: boolean;
}

export interface MethodChoice {
  id: string;
  name: string;
  sentence: string;
  error: number | null;
  baseline_error: number | null;
  baseline: string;
}
export interface RecommendedMethod {
  status: "pending" | "tested";
  split_method: MethodChoice | null;
  order_method: MethodChoice | null;
}

export interface PhasingMonth {
  date: string;
  forecast: number;
  percent: number;
  amount: number;
  flat_percent: number;
  flat_amount: number;
  historical_percent: number | null;
  historical_amount: number | null;
  overridden?: boolean;
  engine_share?: number;
  engine_units?: number;
  /** Engine v2: the override applied to this month, null when none. */
  override?: Override | null;
}
export interface PhasingProduct {
  product: string;
  model: string;
  annual_total: number;
  months: PhasingMonth[];
  recommended_method?: RecommendedMethod;
  /** The methods actually serving this brand; null when a fallback serves it. */
  applied_methods?: { split_method: string | null; order_method: string | null };
}
export interface Phasing extends Context {
  products: PhasingProduct[];
  skips?: { product: string; reason: string }[];
}

export interface HeadlineProduct {
  product: string;
  model: string;
  model_error_percent: number;
  flat_error_percent: number;
  sentence: string;
  points: number;
  outcome: "better" | "tie" | "worse";
  recommended_method?: RecommendedMethod;
}
export interface Headline extends Context {
  products: HeadlineProduct[];
}

export interface DriverRow {
  product: string;
  date: string;
  forecast_sell_in: number;
  forecast_sell_out: number;
  opening_stock: number;
  target_stock: number;
  projected_stock: number;
  target_cover_weeks: number;
  gap: number;
  explanation?: string;
}
export interface Drivers extends Context {
  drivers: DriverRow[];
}

export type Family =
  | "public_holidays"
  | "eofy"
  | "year_end"
  | "pbs_price_changes";
export interface AdjustmentRow {
  product: string;
  date: string;
  unadjusted: number;
  families: Record<string, number>;
  net_events: number;
  adjusted: number;
  saved_forecast: number;
  clipped: boolean;
}
export interface Adjustments extends Context {
  rows: AdjustmentRow[];
  factors?: { id: string; family?: string; on?: boolean }[];
  note?: string;
}

export interface ScenarioMonth {
  date: string;
  base_forecast: number;
  scenario_forecast: number;
  base_percent: number;
  scenario_percent: number;
}
export interface Scenario extends Context {
  products: { product: string; months: ScenarioMonth[] }[];
}

export interface Miss {
  product: string;
  month: string;
  forecast_method: string;
  forecast: number;
  actual_orders: number;
  pharmacy_sales: number | null;
  demand_part: number | null;
  stock_before: number | null;
  stock_after: number | null;
  doh_before: number | null;
  doh_after: number | null;
  stock_part: number | null;
  unexplained: number | null;
  channel_data: boolean;
  /** Engine branch feat/2026-10-16-engine-demo-fixes: one plain sentence, stock as context. */
  context_sentence?: string;
  /** Engine branch: false on the test data (no stock estimate explained a miss). Not shown. */
  stock_explains_miss?: boolean;
  by_customer: {
    customer: string;
    actual: number;
    recent_average: number;
    difference: number;
  }[];
  notes: string[];
}

export interface Arrived {
  product: string;
  month: string;
  orders: number | null;
  pharmacy_sales: number | null;
  doh: number | null;
  stock_estimated: number | null;
  sources: string[];
}

export interface Change {
  product: string;
  month: string;
  now_is_actual?: boolean;
  before_share: number | null;
  now_share: number | null;
  before_units: number | null;
  now_units: number | null;
  difference_units: number | null;
  reason: "new_actuals" | "assumption_change" | "override" | "method_change";
  by?: string;
}
export interface Override {
  id: string;
  product: string;
  month: string;
  share?: number | null;
  units?: number | null;
  reason: string;
  by: string;
  created_at?: string;
}
export interface Note {
  id?: string;
  product: string;
  month: string;
  text: string;
  by: string;
  created_at?: string;
}
export interface Submission {
  submission_id: string;
  run_id: string;
  submitted_at: string;
}

export interface CustomerWeeks {
  customer: string;
  weeks: { week: string; orders: number }[];
  rhythm: EngineRhythm | null;
}
export interface EngineRhythm {
  period_weeks: number;
  phase: number;
  matched: number;
  of: number;
  next_order_week?: string;
}
/** Engine v2 response of GET /datasets/{id}/customers?product=&as_of= */
export interface CustomersResponse {
  dataset_id: string;
  as_of?: string;
  note?: string;
  products: {
    product: string;
    weeks: string[];
    customers: { customer: string; orders: number[]; total: number; rhythm: EngineRhythm | null }[];
  }[];
}
export interface Customers {
  dataset_id: string;
  product: string;
  note?: string;
  customers: CustomerWeeks[];
}

export interface Commentary {
  text: string;
  source: string;
  note?: string;
}
