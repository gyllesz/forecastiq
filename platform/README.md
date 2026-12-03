# ForecastIQ app (showcase)

The ForecastIQ web app, trimmed for the public showcase. Next.js, TypeScript, Tailwind, Recharts. Four steps, in the order a finance analyst works each month: Upload, Snapshot, Plan, Report. Dark theme follows the device setting.

Copied on 20 Oct 2026 from the hackathon app, unchanged, with every data file left behind. The design it implements: [element table](../docs/trimmed-app-2026-10-20/ELEMENTS.md) and [mockup](../docs/trimmed-app-2026-10-20/trimmed-app-mockup.html).

All data here is invented: brands `BRAND-A` to `BRAND-F`, wholesalers `WHOLESALER ONE PTY LTD` and on. It was generated with a fixed seed; the three workbooks are in `engine/data/`:

| Path | What it is |
|---|---|
| `public/snapshot/` | Saved engine answers. The app reads them when no engine runs; the test engine replays them. |
| `public/sku-mix.json` | Each brand's products and their share of orders. |
| `tests/fixtures/upload/` | The three workbooks to drop on Upload. They match the saved answers. |

## Run

```sh
npm ci
npx tsx tests/fixture-engine.ts 8211                       # test engine on the saved answers
ENGINE_URL=http://127.0.0.1:8211 npm run dev               # http://127.0.0.1:3201
```

Open the page, press "Upload this month's files" and choose the three files in `tests/fixtures/upload/`. The forecast builds once all three are read. Without any engine the app falls back to the saved answers ("Saved data, read only") and the same upload works.

Against the real engine (`engine/`, reading the synthetic workbooks, see [deploy/README.md](deploy/README.md)), set `ENGINE_URL` to its loopback address. The engine's own API names its workbook route `/datasets/lilly` and its field `lilly_sources`; the app calls them by those names and never shows them.

## Verify

```sh
npm run typecheck && npm run lint && npm test && npm run build
npx playwright test                                    # test engine: 1440 Chromium, 393 Chromium touch, 393 WebKit
node scripts/shots.mjs http://127.0.0.1:3201 docs/screenshots/after --html   # dark captures of each step at 1440 and 390 px
```

`scripts/shots.mjs` uploads the three files headlessly and saves `{1-upload,2-snapshot,3-plan,4-sheet,5-report}-dark-{1440,390}.png`, the names `../scripts/prepare-shots.py` reads, plus the approved design's extra states: `1b-upload-early` (a file that ends a month early), `3c-plan-factor` (a factor included, prices entered) and `3d-plan-factor-removed` (with Undo). `--html` also saves each step's rendered page for slopcheck.

Captures: [before the trim](docs/screenshots/before/) (the hackathon app on the same invented data) and [after](docs/screenshots/after/).

## Production deployment

The app ships as two containers (web and engine), runs on Kubernetes with Prometheus and Grafana monitoring, and has Terraform for Azure Container Apps and a GitHub Actions pipeline. Everything was proven locally on a kind cluster, and it has run live on Azure Container Apps since 27 Nov 2026 ([deploy README](deploy/README.md)).

```mermaid
flowchart LR
  subgraph kind["Local: Kubernetes on kind"]
    B[Browser] --> ING[Ingress nginx]
    ING --> WEB["web, Next.js<br/>allowlisted proxy"]
    WEB --> ENG["engine, FastAPI<br/>one replica"]
    PROM[Prometheus] -->|scrapes /metrics| ENG
    GRAF[Grafana] -->|queries| PROM
  end
  subgraph gh[GitHub]
    GA[GitHub Actions<br/>test, scan, build] --> GHCR[(GHCR images)]
  end
  subgraph az[Azure]
    TF[Terraform] --> CAW["Container App web<br/>public"]
    TF --> CAE["Container App engine<br/>needs shared key"]
    CAW -->|X-Engine-Key| CAE
  end
  GA -->|manual approval| TF
  GHCR -->|image pull| CAW
  GHCR -->|image pull| CAE
```

![The Plan step served through the Ingress on a local kind cluster](deploy/docs/screenshots/app-plan.png)

Run steps, more screenshots, terminal proof and the design trade-offs: [deploy/README.md](deploy/README.md) and [deploy/LEARNING.md](deploy/LEARNING.md). The engine used by those images is in `engine/`.
