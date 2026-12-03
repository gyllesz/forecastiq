# ForecastIQ

Demand forecasts per brand for a monthly planning job, tested against simple baselines. Built at the Lilly x Western Sydney University Hackathon (2nd place, Launch Pad, Factory of the Future, 16 October 2026). All data in this repository is invented.

![The Plan step: a twelve month forecast with a likely range for each month](public/shots/plan-desktop.png)

The user is a finance analyst who knows Excel, not statistics. The app follows the order of the monthly work in four steps:

- **Upload:** the month's orders, pharmacy sales and wholesaler stock, with a check that all three files run to the same month.
- **Snapshot:** flags brands where orders and pharmacy sales differ by more than 15%, so a stock-up is not mistaken for a demand drop.
- **Plan:** a 12 month forecast per brand with a likely range, one-month changes that keep the year total, and external factors.
- **Report:** a plain-English summary, figures for finance and supply, copy for Excel.

The engine tests several forecasting methods on each brand's past orders with rolling backtests and uses the best ranked, scored by WAPE against naive baselines. Best on past tests is not a promise about the future.

## What is where

| Path | What it is |
|---|---|
| `app/`, `components/`, `public/` | The showcase landing page (Next.js, Tailwind), deployed by Vercel from the repository root |
| `platform/` | The working app and its production deployment: web app, Python forecasting engine, containers, Kubernetes, monitoring, Terraform for Azure, CI |
| `docs/` | Design notes and approved mockups |

## Platform

The app in `platform/` ships as two containers (web and engine), runs on Kubernetes with Prometheus and Grafana monitoring, and has Terraform for Azure Container Apps and a GitHub Actions pipeline (`.github/workflows/platform-ci.yml`). It was proven locally on a kind cluster and has run live on Azure Container Apps since 27 Nov 2026 ([deploy README](platform/deploy/README.md)).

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


![The Plan step served through the Ingress on a local Kubernetes cluster](platform/deploy/docs/screenshots/app-plan.png)

Run steps, more screenshots, terminal proof and design trade-offs: [platform/deploy/README.md](platform/deploy/README.md) and [platform/deploy/LEARNING.md](platform/deploy/LEARNING.md).
