# Learning notes: what I built around ForecastIQ and why

ForecastIQ was already a working app: a web page (Next.js) that asks a forecasting service (the engine, Python) for numbers. This layer does not change what it forecasts. It changes how the app is packaged, run, watched and put on the internet. Every section below says the idea in plain words first, then the term.

## The pieces

### Docker image
**Plain words.** A sealed lunchbox: the program, the exact ingredients it needs and the instructions to run it, so it behaves the same on my laptop, in CI and in the cloud. Analogy: a shipping container. The ship does not care what is inside. It stops matching where a container still shares the host's kernel, unlike a full virtual machine.

- **Multi-stage build.** Build in a messy kitchen, serve from a clean plate. Stage one installs packages and compiles; stage two copies only the result. The engine image is 766 MB and the web image 305 MB. The engine is big because the forecasting libraries (pandas, scipy, statsmodels, pyarrow) are big. I left out torch, prophet and the foundation models, which the demo never loads and which would add gigabytes.
- **Non-root user.** The program runs as an ordinary user (id 10001), so if someone breaks into it they do not own the container.
- **Health endpoints.** `/healthz` on both services, plus `/ready` on the engine. See probes below.

### Docker Compose
**Plain words.** One file that says "start these two lunchboxes together and let them talk". `docker compose up` gives me the whole app on my laptop. The web finds the engine by the name `engine`.

### Kubernetes (on kind)
**Plain words.** A building manager for containers. I tell it "I want one web pod and one engine pod, always healthy", and it starts them, replaces any that die and routes traffic. Analogy: a restaurant manager who keeps the right number of cooks on shift. It stops matching because Kubernetes also does networking, config and rolling updates, not only staffing.

- **kind** ("Kubernetes in Docker") runs a whole cluster inside one container on my laptop. Free, throwaway, same API as the real thing.
- **Deployment:** how many copies of a pod and how to replace them.
- **Service:** a stable name and address in front of changing pods (`engine`).
- **Ingress:** the front door from outside the cluster to the web Service. The engine Service has no ingress, so nothing outside reaches it directly at the network level. But the engine has no login and the public web app proxies to it, so the proxy is the real gate: it forwards only the calls the UI makes and answers 404 to the rest (metrics, docs, deleting runs). The Ingress also limits request rate and body size per client IP.
- **ConfigMap:** settings kept out of the image, so the same image runs anywhere.
- **Requests and limits:** a request is what a pod is guaranteed (used to place it); a limit is the ceiling (CPU is throttled above it, memory above it gets the pod killed).

### Probes
**Plain words.** The manager poking each pod. Three kinds:
- **Liveness:** "are you stuck?" If it fails, Kubernetes restarts the pod. `/healthz` does no work, so a busy forecast cannot make it fail.
- **Readiness:** "can you take a customer right now?" If it fails, the pod is removed from the Service but not restarted. The engine's `/ready` checks the workbooks exist.
- **Startup:** "give me time to boot". Python takes a few seconds to import, so liveness waits for this one first.

Trade-off: if liveness is too strict it kills a healthy pod under load, which makes load worse.

### HorizontalPodAutoscaler (HPA)
**Plain words.** A thermostat for pod count. When engine pods average more than 70% of their requested CPU it adds pods (up to 3), and removes them after two minutes of quiet. I kept it as an explicit demo, `deploy/k8s/hpa-demo.yaml`, not in the default deploy, because it does not make this engine scale usefully (below). In the demo I watched it go from 1 to 3 pods while forecasts ran: that shows the mechanism, not better throughput. It needs metrics-server to read CPU.

Honest limit: the engine is stateful. It keeps a run's results on its own pod's disk, so another pod cannot answer "how is run 17 going?". Every request comes from the one web pod, so extra engine pods would get little traffic, and a scale-down deletes the runs on the removed pod. `sessionAffinity: ClientIP` on the Service is only a stopgap (it pins one client IP to one pod, and all clients look like the web pod). So the default is one engine replica everywhere, including Azure. The real fix is to keep runs in shared storage (a database or object store), after which the engine can scale freely.

### Prometheus and Grafana
**Plain words.** Prometheus is a reporter that visits every engine pod every 15 seconds and writes down its numbers (`/metrics`). Grafana draws those numbers as charts. The engine counts requests, times each request and times each forecast run. A histogram stores "how many took under 0.1 s, under 0.5 s..." so I can ask for the 95th percentile (the time 95 out of 100 requests beat), which is more honest than an average.

Prometheus finds pods by asking the Kubernetes API for pods with a `prometheus.io/scrape` annotation, so any new engine pod is picked up without editing config. The route label uses the template (`/runs/{run_id}`), never the real id, otherwise every run would create a new series and memory would grow.

### Terraform
**Plain words.** A written shopping list for cloud resources. I describe what I want in files; Terraform compares that with what exists and does only the difference. `plan` shows the difference, `apply` does it, `destroy` removes it. Analogy: a recipe card instead of cooking from memory. It stops matching where Terraform also keeps a state file remembering what it made, which must be stored safely (remote state in an Azure storage container).

Why not click in the portal: clicks cannot be reviewed, repeated or undone. Why not Azure's own Bicep: Terraform works across clouds and is what job ads name.

### Azure Container Apps
**Plain words.** You hand Azure a container and it runs it, with HTTPS and scaling, without you running a cluster. By default both apps scale to zero when nobody uses them, so idle time has no usage charge, but the engine then loses any run in progress (runs live on its disk), so the app asks you to upload again after a long pause. `demo_mode = true` keeps one engine replica running for a demo at roughly US$16 to US$18 a month (my estimate from published per-second rates, not checked against a bill).

The engine is a second Container App. On my student subscription the environment is an "Express" one, and Express environments cannot keep an app private: no internal address between apps, no plain HTTP between apps, and no sidecar containers. I tried an internal engine app and then a sidecar in the web app, and Azure refused both. So the engine has a public address and refuses every request without a shared key (an `X-Engine-Key` header). Terraform generates the key and both apps read it as a Container Apps secret; the web app adds it on the server, so the browser never sees it. The web app also forwards only the calls the UI makes. The trade-off against a private network: a key is one shared secret, so if it leaks the engine is open until I rotate it, and there is no network boundary behind it. The key is also in the Terraform state file, so that file has to stay private.

### Budget alerts
**Plain words.** A smoke alarm for the US$100 student credit: Azure emails me when the month's spend reaches US$20 and US$50, so a forgotten AKS node cannot quietly burn the credit. It warns, it does not switch anything off, and it can lag a day. Whether the student offer supports budgets is not confirmed (see `deploy/README.md`), so the budget can be switched off with one variable.

### GitHub Actions and GHCR
**Plain words.** Actions is a robot that runs my checks on every push: lint, typecheck, tests, build the images, check the Terraform. GHCR (GitHub Container Registry) is the shelf where built images are stored for Azure to pull. The deploy step waits for a human to approve the `production` environment. Azure never sees a stored password; GitHub proves who it is with a short-lived token (OIDC), once that is set up. Third-party actions are pinned to a commit SHA, Dependabot proposes updates, a smoke job starts the containers and calls them, and Trivy scans the images for fixable critical vulnerabilities.

## Choices and trade-offs

| Choice | Why | Cost of the choice |
|---|---|---|
| Container Apps for the always-on demo, AKS only briefly | Container Apps scales to zero and its free monthly grant (180,000 vCPU-seconds, 360,000 GiB-seconds, 2 million requests) covers this demo. AKS removes only the control-plane fee on the Free tier; the node costs money all day. | Less Kubernetes to show on Azure. I show Kubernetes on kind and AKS for a short demo, then destroy it. |
| GHCR instead of Azure Container Registry | ACR charges a daily fee; GHCR is free for public packages and sits beside the code. | Images must be public (the default, so no registry token ends up in Terraform state); a private image needs a token, which is then stored in the state file. Pulls leave Azure's network, so cold starts are a bit slower. |
| Scale to zero (default) | No usage charge when idle. | The first visit after idle waits for a cold start, longer for the engine because Python must import its libraries. Runs are lost when the replica goes away. `demo_mode` trades about US$16 to US$18 a month for no cold start. |
| Plain YAML with kustomize instead of Helm | Fewer moving parts to explain; `kubectl apply -k` is built in. | No templating, so two environments need overlays. Helm earns its place once I have several environments. |
| Prometheus scrapes pods, not a Service | Each pod's numbers stay separate. | Needs a small read-only permission on pods in one namespace. |
| Read-only root filesystem in the pods | A compromised pod cannot write files into itself. | I had to name the folders that need writing (`/app/results`, `/app/.cache`) as temporary volumes. |
| Local Terraform state first, remote state before CI deploys | Works on day one from the laptop. | State on a laptop is a single point of failure, and the CI deploy job refuses to run without `backend.tf`. |

## Things that went wrong, so I can say them in an interview

- The first engine image crashed on start: the code imports `httpx` and I had left it out of the requirements. Running the container (not just building it) found it.
- Next.js `output: "standalone"` makes a small server folder, but I switched it on only inside the Docker build so `next start` still works unchanged.
- The web proxy refused any engine address that was not loopback, a safety rule. Containers reach the engine by name, so I added an explicit opt-in (`ENGINE_ALLOW_REMOTE=1`) with a test, instead of removing the rule.
- Probes were flooding the request counter, so `/healthz`, `/ready` and `/metrics` are excluded from request metrics.

## Ten interview questions

**1. What did you do on this project?**
The app already worked. I added the delivery side: Docker images, a compose file, Kubernetes manifests tested on kind, Prometheus and Grafana, Terraform for Azure, and a GitHub Actions pipeline. I wrote the failing test before the code for the metrics and health endpoints, the web proxy allowlist and a metrics bug a reviewer found (a gauge that could stay stuck at 1).

**2. Why containers?**
So the same thing runs on my laptop, in CI and on Azure. It removes "works on my machine".

**3. What is a multi-stage build and why use one?**
Build in one stage, copy only the output into a clean final stage. The image is smaller and has no compilers or build caches in it, which also means less to attack.

**4. Explain liveness versus readiness.**
Liveness asks "are you stuck", and failing means restart. Readiness asks "can you serve now", and failing means stop sending traffic but leave it running. I keep liveness cheap so load cannot trigger restarts.

**5. How does the autoscaler decide, and what are its limits?**
It compares average CPU against the CPU the pod requested and adds pods above 70%. In a demo I saw it go from 1 to 3 pods during forecasts, which shows the mechanism. It does not make my engine scale well: the engine keeps run results on its own pod's disk, all traffic comes through one web pod, and a scale-down deletes runs. So the default is one engine replica, and session affinity is only a stopgap. The real fix is shared storage for runs, then scaling out is safe.

**6. Why Terraform?**
Infrastructure written as files can be reviewed, repeated and destroyed. I can show the plan before anything is created, and the same code builds the environment again if it is lost.

**7. Container Apps or AKS?**
For an app this size, Container Apps: no cluster to run, scale to zero, and the free grant covers it. I would choose AKS when I need Kubernetes features such as custom controllers, many services or fine network control. I built an off-by-default AKS module to show I can.

**8. What does Terraform state do and what is the risk?**
It records what Terraform created so it can compute the difference next time. Lose it and Terraform no longer knows what exists. It can also hold secrets, so it belongs in a private remote backend, not in git.

**9. How did you monitor it?**
The engine exposes request counts, request latency and forecast duration at `/metrics`. Prometheus scrapes each pod, and a Grafana dashboard shows rate, 95th percentile latency, errors and forecast time. I used histograms so I can report percentiles, not averages.

**10. What would you do next?**
Store run results in a shared database so the engine can scale past one replica, add alerting on error rate and latency, use separate dev and prod environments with Terraform workspaces or folders, and scan images for vulnerabilities in the pipeline.
