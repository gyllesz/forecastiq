# ForecastIQ deployment

How to run the ForecastIQ app in containers, on a local Kubernetes cluster, with monitoring, and on Azure. All data is invented; the three workbooks the engine reads are copied to `engine/data/`. For the why behind each choice, read [LEARNING.md](LEARNING.md).

**Where this lives:** the platform is the `platform/` folder of this repository. The landing page at the repository root is deployed separately by Vercel and does not use it. The CI workflow is `.github/workflows/platform-ci.yml` at the repository root (GitHub only reads workflows there) and runs inside `platform/`.

## Architecture and proof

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

![The Snapshot step in the app, served through the Ingress on a local kind cluster](docs/screenshots/app-snapshot.png)

*The Snapshot step, built by the engine through the Ingress (127.0.0.1:8480). All data is invented.*

![The Plan step with a twelve month forecast](docs/screenshots/app-plan.png)

*The Plan step after a forecast was built by the engine pod.*

![Grafana dashboard for the engine](docs/screenshots/grafana-dashboard.png)

*Grafana "ForecastIQ engine" dashboard: request rate and latency per route, forecast duration, and runs finished, from Prometheus scraping the engine.*

Terminal proof from the local cluster (`kubectl get pods`):

```text
NAMESPACE       NAME                                       READY   STATUS      RESTARTS   AGE
forecastiq      engine-77d57496fc-rn9c5                    1/1     Running     0          5m13s
forecastiq      web-7f67dc4f74-s7j2f                       1/1     Running     0          5m13s
ingress-nginx   ingress-nginx-controller-b4b746f47-gk885   1/1     Running     0          37m
kube-system     metrics-server-7c544f8996-pfdt5            1/1     Running     0          36m
monitoring      grafana-5bc568897c-jfsk2                   1/1     Running     0          5m13s
monitoring      prometheus-5b5ddfb586-2sqml                1/1     Running     0          5m13s
```

Prometheus after five distinct forecast runs, and the engine's own average per run:

```text
$ curl -s localhost:9410/api/v1/query --data-urlencode 'query=sum by (status) (forecastiq_forecast_runs_total)'
{"status":"success","data":{"resultType":"vector","result":[{"metric":{"status":"completed"},"value":[1795771756.563,"5"]}]}}

$ curl -s localhost:9410/api/v1/query --data-urlencode 'query=forecastiq_forecast_duration_seconds_sum / forecastiq_forecast_duration_seconds_count'
{"status":"success","data":{"resultType":"vector","result":[{"metric":{"app":"engine","job":"forecastiq-engine","pod":"engine-77d57496fc-rn9c5"},"value":[1795771756.704,"18.3057170170001"]}]}}
```

The public proxy refuses what the UI never calls:

```text
$ curl -s -o /dev/null -w "%{http_code}\n" localhost:8480/engine/metrics     -> 404
$ curl -s -o /dev/null -w "%{http_code}\n" localhost:8480/engine/llm/status  -> 404
$ curl -s localhost:8480/engine/health                                        -> {"status":"ok"}
```

Autoscaler demo (`deploy/k8s/hpa-demo.yaml`, not part of the default deploy), from an earlier run with three forecasts started at once. This shows how the mechanism reacts to CPU. It is not useful scaling for this engine: runs live on the disk of the pod that started them, so the default is one replica (see [LEARNING.md](LEARNING.md)).

```text
$ kubectl -n forecastiq get hpa engine -w
NAME     REFERENCE           TARGETS         MINPODS   MAXPODS   REPLICAS   AGE
engine   Deployment/engine   cpu: 2%/70%     1         3         1          17m
engine   Deployment/engine   cpu: 226%/70%   1         3         1          18m
engine   Deployment/engine   cpu: 391%/70%   1         3         3          18m
engine   Deployment/engine   cpu: 73%/70%    1         3         3          18m
engine   Deployment/engine   cpu: 2%/70%     1         3         3          19m
```


| Piece | Where | Ports (host) |
|---|---|---|
| Web (Next.js) | `Dockerfile` | compose 3410, kind 8480 |
| Engine (FastAPI) | `engine/Dockerfile` | compose 8410 |
| Compose file | `docker-compose.yml` | |
| Kubernetes | `deploy/k8s/`, `deploy/k8s/monitoring/`, `deploy/overlays/aks/` | Prometheus 9410, Grafana 3411 (port-forward) |
| Terraform (Azure) | `deploy/terraform/` | |
| CI/CD | `../.github/workflows/platform-ci.yml`, `../.github/dependabot.yml` (repository root) | |

All commands run from `platform/` unless a path starts with `../`.

## Azure account

Built for an Azure for Students subscription: US$100 credit for 12 months, no card. Keep your own IDs and email out of committed files: they go in `deploy/terraform/terraform.tfvars`, which is git-ignored (copy `terraform.tfvars.example`).

Applied 27 to 28 Nov 2026 (Terraform state in `deploy/terraform/`). Live in resource group `rg-forecastiq`: `ca-forecastiq-web` and `ca-forecastiq-engine` on Azure Container Apps, both Running when checked 4 Dec 2026. The web app is at https://ca-forecastiq-web.thankfulforest-ebc4fe02.newzealandnorth.azurecontainerapps.io (cold start about 7 s).

## What the engine exposes, and what the public can reach

The engine is the hackathon's forecast-bench, trimmed to its source and a few tests, reading three invented workbooks from `FORECASTIQ_DATA_DIR` (default `engine/data/`). It has no user login. Its only built-in protection is the optional shared-key check below (`ENGINE_SHARED_KEY`): off in compose and kind, where the engine is not publicly reachable, and on in the Azure deployment, where it is. Added: `GET /healthz` (liveness), `GET /ready` (workbooks present), `GET /metrics` (Prometheus).

The public web app proxies the UI's calls to the engine at `/engine/...`. On compose and kind that proxy is the engine's only gate (the engine has no public address there); on Azure the shared key is a second one: `lib/engine-policy.ts` lists the exact method and path pairs the UI uses and answers 404 to everything else (`/metrics`, `/healthz`, `/ready`, `/llm/*`, docs, run export, commentary, deleting runs). It caps request bodies at 20 MB, and `/engine/health` returns only `{"status":"ok"}`. A non-loopback `ENGINE_URL` is accepted only when `ENGINE_ALLOW_REMOTE=1`.

Rate limiting: the kind Ingress limits each client IP (30 requests a second, burst 5x, 20 connections). Azure Container Apps has no per-IP rate limit of its own; that needs Azure Front Door or Application Gateway with a WAF in front, which is not part of this demo and costs money. On Azure the engine is protected by the shared key, and the web app by the allowlist and body cap.

## 1. Docker Compose

```sh
docker compose up --build -d
curl -s localhost:8410/ready          # {"status":"ready"}
# browse to http://127.0.0.1:3410, then Upload and pick the three files in tests/fixtures/upload/
docker compose down
```

Headless check that a forecast builds through the web proxy: `node scripts/shots.mjs http://127.0.0.1:3410 /tmp/shots`.

If `docker compose` says it is an unknown command, link the plugin once: `mkdir -p ~/.docker/cli-plugins && ln -s /opt/homebrew/bin/docker-compose ~/.docker/cli-plugins/docker-compose`.

## 2. Kubernetes on kind

```sh
kind create cluster --config deploy/k8s/kind-cluster.yaml
docker build -t forecastiq-engine:local engine && docker build -t forecastiq-web:local .
kind load docker-image forecastiq-engine:local forecastiq-web:local --name forecastiq

# Ingress controller and metrics-server (the autoscaler reads CPU from it)
kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/controller-v1.12.0/deploy/static/provider/kind/deploy.yaml
kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/download/v0.7.2/components.yaml
kubectl -n kube-system patch deploy metrics-server --type=json \
  -p='[{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"--kubelet-insecure-tls"}]'
kubectl -n ingress-nginx wait --for=condition=ready pod -l app.kubernetes.io/component=controller --timeout=240s

kubectl apply -k deploy/k8s
kubectl -n forecastiq get pods
curl -s localhost:8480/healthz        # through the Ingress
node scripts/shots.mjs http://127.0.0.1:8480 /tmp/shots-kind
```

The `--kubelet-insecure-tls` patch is for kind only (its kubelet certificate is self-signed).

Autoscaler demo (optional, not part of the default deploy): `kubectl apply -f deploy/k8s/hpa-demo.yaml`, run a few forecasts at once, and `kubectl -n forecastiq get hpa -w`. It shows how an autoscaler reacts to CPU. It does not make the engine scale usefully: runs live on the disk of the pod that started them, so the default and the Azure cap are one engine replica. Remove it with `kubectl delete -f deploy/k8s/hpa-demo.yaml && kubectl apply -k deploy/k8s`.

The manifests include a NetworkPolicy (only the web pods and Prometheus may reach the engine; only the ingress controller may reach the web pods). kind's default network plugin may not enforce it; managed clusters such as AKS do.

Tear down: `kind delete cluster --name forecastiq`.

## 3. Monitoring

```sh
kubectl apply -k deploy/k8s/monitoring
kubectl -n monitoring create secret generic grafana-admin --from-literal=password="$(openssl rand -hex 12)"
kubectl -n monitoring port-forward svc/prometheus 9410:9090 &
kubectl -n monitoring port-forward svc/grafana 3411:3000 &
```

- Targets: `curl -s localhost:9410/api/v1/targets` lists one `up` target per engine pod.
- A metric: `curl -s localhost:9410/api/v1/query --data-urlencode 'query=sum(forecastiq_forecast_runs_total)'`.
- Dashboard: http://127.0.0.1:3411/d/forecastiq-engine (viewing needs no login; the admin password is in the Secret: `kubectl -n monitoring get secret grafana-admin -o jsonpath='{.data.password}' | base64 -d`).
- Dashboard source: `deploy/k8s/monitoring/dashboards/forecastiq.json`.

Engine metrics: `forecastiq_http_requests_total{method,path,status}`, `forecastiq_http_request_duration_seconds` (histogram), `forecastiq_forecast_duration_seconds` (histogram), `forecastiq_forecast_runs_total{status}`, `forecastiq_runs_in_progress`. Probe and scrape paths (`/healthz`, `/ready`, `/metrics`) are not counted.

## 4. Azure with Terraform

Not run yet. The owner does these steps. The primary path is to apply from the laptop; CI deploy (section 5) is optional and needs remote state first.

### Before the first apply

```sh
az login                                   # opens a browser: the owner only
az account set --subscription <subscription-id>

# 1. Register the resource providers once (a student subscription may not let Terraform do it).
for ns in Microsoft.App Microsoft.OperationalInsights Microsoft.Consumption Microsoft.ContainerService; do
  az provider register --namespace $ns --wait
done

# 2. Check which regions the subscription allows. Azure for Students limits them by policy;
#    the allowed ones on the first deployment were newzealandnorth, eastasia, indonesiacentral,
#    malaysiawest and koreacentral; pick one and set `location`.
az account list-locations --query "[?metadata.regionCategory=='Recommended'].name" -o tsv
az policy assignment list --query "[].{name:displayName, params:parameters}" -o json
```

### Apply

```sh
cd deploy/terraform
cp terraform.tfvars.example terraform.tfvars   # fill in the subscription ID, region, image owner and budget email
terraform init
terraform plan                                  # read it: what will be created
terraform apply                                 # creates real resources: needs the owner's go
terraform output web_url
```

Push the repo and let CI publish the images to GHCR first, and make the two packages public (GitHub, Packages, Package settings): the apps cannot start without images, and a public package means no registry token has to be stored (a token given to Terraform lands in the state file).

What it creates: a resource group, a Log Analytics workspace, a Container Apps environment, a random shared key, and two Container Apps: the web app (public, up to 2 replicas, 0.25 vCPU, 0.5 GiB) and the engine (0.75 vCPU, 1.5 GiB, at most one replica). A forecast run uses up to about 1.3 GiB, so keep the engine at 1.5 GiB or more.

**Why the engine is public, and what protects it.** The student subscription only gets an Azure Container Apps "Express" environment (a second environment fails with `MaxNumberOfRegionalExpressEnvironmentsInSubExceeded`). In an Express environment an app cannot be made private: there is no working internal address between apps (the `.internal.` name does not resolve), plain HTTP between apps is refused (`ExpressAllowInsecureNotSupported`), and sidecar containers are refused (`ExpressSidecarContainersNotSupported`). So the engine has a public address, and three layers stand in front of it:

1. **Shared key.** Terraform generates a 48 character random key and gives it to both apps as a Container Apps secret (referenced by the `ENGINE_SHARED_KEY` environment variable, never a plain value). The engine answers 401 to every request without the matching `X-Engine-Key` header (compared in constant time). Only `GET /healthz` and `GET /ready` are open, because container probes call the container directly and carry no header; they return a status only. `/metrics`, the API docs and every API route need the key. If `ENGINE_SHARED_KEY` is unset the check is off, which is why compose, kind and the tests are unchanged.
2. **The web app adds the key on the server** and never sends it to the browser. It also forwards only the calls the UI makes (allowlist) and caps request bodies.
3. **Rate limiting is not available** for Container Apps without Front Door or Application Gateway with a WAF (not part of this demo). So someone can still send junk requests to the engine's public address and get 401s; they cannot read or run anything.

The key is also stored in the Terraform state file, so the state must stay private: local and git-ignored, or a private remote backend. To rotate it, run `terraform apply -replace=random_password.engine_key`; both apps restart with the new key.

Trade-off against a private network: a key is one shared secret over HTTPS. If it leaks, whoever has it can use the engine until you rotate it, and there is no network boundary behind it. A private network or an internal-only app (on a non-Express environment or AKS) removes that exposure, but this subscription cannot create one.

**Region.** The Azure for Students policy forbids the Australian regions. The allowed ones on this subscription are `newzealandnorth` (used), `eastasia`, `indonesiacentral`, `malaysiawest` and `koreacentral`. `location` defaults to `newzealandnorth`.

### Cost

- Container Apps has a monthly free grant of 180,000 vCPU-seconds, 360,000 GiB-seconds and 2 million requests per subscription ([billing](https://learn.microsoft.com/en-us/azure/container-apps/billing)). Whether that grant is applied to Azure for Students credit is not confirmed; assume it may not be.
- Default (`demo_mode = false`): both apps scale to zero, so there is no usage charge when idle. Cost of that: the first visit waits for a cold start, and the engine keeps runs and datasets on its own disk, so after a scale-down or restart they are gone and the app asks you to upload again.
- `demo_mode = true` keeps one engine replica running. It is billed at a reduced idle rate when it is not serving requests. My estimate: 0.75 vCPU and 1.5 GiB for a 30-day month is about 2.0 million vCPU-seconds and 3.9 million GiB-seconds. At the published rates I remember (idle US$0.000003 per vCPU-second, US$0.000003 per GiB-second; the pricing page did not show rates to me, so check the [calculator](https://azure.microsoft.com/pricing/calculator/?service=container-apps)), that is about US$16 to US$18 a month with or without the free grant. Turn it on for a demo and off afterwards.

### Budget alerts

`budget.tf` creates a subscription budget (US$100 a month) that emails the addresses in `budget_alert_emails` when spend in a month reaches 20% (US$20) and 50% (US$50). It sends email only and stops nothing. Azure checks budgets about once a day, and a new subscription can take up to 48 hours before Cost Management works. The budget resets each month, so slow spending across many months would not trip it: also check the credit balance in the portal now and then. The start date defaults to the first day of the month you plan in (Azure rejects a start in a past month).

Are budgets supported on Azure for Students (offer MS-AZR-0170P)? Not confirmed. Microsoft's [budgets tutorial](https://learn.microsoft.com/en-us/azure/cost-management-billing/costs/tutorial-acm-create-budgets) supports subscription-scope budgets and names no student exclusion, and Microsoft's student guidance says to use budgets to conserve the credit ([article](https://techcommunity.microsoft.com/blog/educatordeveloperblog/azure-cost-management-for-azure-for-student-subscriptions/3734793)), but that article does not say budgets work on the student offer. If `terraform apply` rejects the budget, set `enable_budget = false` and check the remaining credit by hand every few days ([where the credit balance is shown](https://learn.microsoft.com/en-us/azure/education-hub/navigate-costs)). That is a manual fallback, not an alert; no documented automatic one was found for this offer.

### AKS demo (costs money while it exists)

WARNING: the AKS node bills every hour it exists. One `Standard_D2s_v3` is on the order of US$70 a month, so left running it uses the whole US$100 credit in five to six weeks, and the budget only emails. Check what your subscription allows with `az vm list-skus --location <region> --size Standard_D2 --output table`.

```sh
terraform apply -var enable_aks=true       # one system node, Free control plane
az aks get-credentials --resource-group rg-forecastiq --name aks-forecastiq
kubectl apply -k deploy/overlays/aks       # images from GHCR: replace OWNER in the overlay first
kubectl -n forecastiq port-forward svc/web 3410:3000
# Show it, then immediately:
terraform apply -var enable_aks=false      # or: terraform destroy -target=module.aks
```

Destroy checklist: `az aks list -o table` is empty, `az group show -n rg-forecastiq` lists no `aks-` resources, and the portal Cost analysis shows no AKS cost the next day.

### Remote state

Copy `backend.tf.example` to `backend.tf` (the steps to create the storage are in the file) and run `terraform init -migrate-state`. Needed before the CI deploy job: a CI runner starts empty and would otherwise try to create everything again.

Checks that run without Azure: `terraform fmt -check -recursive && terraform init -backend=false && terraform validate`.

## 5. CI/CD on GitHub

`.github/workflows/platform-ci.yml` (repository root) runs on pull requests and pushes to `main` that touch `platform/**`. Third-party actions are pinned to commit SHAs and `.github/dependabot.yml` proposes updates.

| Job | Does | When |
|---|---|---|
| web | lint, typecheck, vitest, build | always |
| engine | ruff, pytest | always |
| smoke | `docker compose up --wait`, then calls the health, ready and proxy endpoints (and checks `/engine/metrics` answers 404) | always |
| terraform | fmt check, validate; plan only with Azure variables and a committed `backend.tf` | fmt and validate always |
| images | builds both images, Trivy scan (fixable critical findings fail), pushes to `ghcr.io/<owner>/forecastiq-{web,engine}` | push on main |
| deploy | `terraform apply` | push on main, after a reviewer approves the `production` environment; fails clearly if `backend.tf` is missing |

Optional CI deploy setup, after the repository is on GitHub (nothing has been pushed yet):

1. Settings, Environments, New environment `production`, tick Required reviewers.
2. Remote state: commit `backend.tf` (section 4).
3. Azure sign-in without a stored password (OIDC): create an app registration and add two federated credentials, because the two jobs present different identities to Azure: one for the `production` environment (the deploy job, subject `repo:<owner>/<repo>:environment:production`) and one for the branch (the plan job has no environment, subject `repo:<owner>/<repo>:ref:refs/heads/main`). Grant it a role at subscription scope (Contributor is enough for the resource group, Container Apps and budget; creating role assignments would need more), because a role limited to one resource group cannot create that group, the subscription budget or register providers. Set repository variables `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` and `BUDGET_ALERT_EMAILS` (HCL list, for example `["you@example.com"]`).
4. Azure for Students often cannot create app registrations (it needs rights in the Entra tenant that student accounts usually lack). If so, skip CI deploy and apply from the laptop.

Validate the workflow locally: `actionlint ../.github/workflows/platform-ci.yml`.

## Local test commands

```sh
npm run lint && npm run typecheck && npm test && npm run build
npx playwright test                         # existing browser tests, unchanged
cd engine && python3.11 -m venv .venv && . .venv/bin/activate && pip install -r requirements-dev.txt && ruff check . && pytest -q
```
