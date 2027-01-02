# Kube Copilot

[![CI](https://github.com/Kayd-06/kube-copilot/actions/workflows/ci.yml/badge.svg)](https://github.com/Kayd-06/kube-copilot/actions/workflows/ci.yml)
[![Images](https://github.com/Kayd-06/kube-copilot/actions/workflows/images.yml/badge.svg)](https://github.com/Kayd-06/kube-copilot/actions/workflows/images.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**An AI incident copilot for Kubernetes.** Point it at a cluster, get a plain-English explanation of what broke, `kubectl` commands to fix it, citations from runbooks and past incidents, and an anomaly score over recent Prometheus metrics. If you enable remediation, it can also propose a fix, which runs only after a signed-in approver accepts it.

The latest release is [v1.1.0](https://github.com/Kayd-06/kube-copilot/releases/tag/v1.1.0), released on 22 December 2026.

Evidence for a Kubernetes failure is usually spread across `kubectl describe`, events, and current and previous container logs. Some problems, such as a memory leak, show up in metrics before a pod starts failing. Kube Copilot gathers this evidence so the operator can check a root-cause hypothesis instead of assembling it by hand.

[Quickstart](#quickstart) · [Helm](#deploy-with-helm-recommended) · [Dashboard](#dashboard) · [API](#api) · [Evaluation](#llm-evaluation) · [Limitations](#limitations)

## What it does

- **Finds broken pods.** Lists pods in `CrashLoopBackOff`, `ImagePullBackOff`, `OOMKilled` and similar states, and gathers their status, events, and current and previous logs.
- **Diagnoses with citations.** A Groq LLM (default `openai/gpt-oss-120b`) streams a root cause, a suggested fix and `kubectl` commands, citing runbooks and saved incidents retrieved from Qdrant. The prompt also includes rollout evidence, the state of Services the pod depends on, and compacted logs. Any OpenAI-compatible endpoint can be used instead of Groq.
- **Flags anomalies early.** An Isolation Forest over Prometheus metrics detects metric changes such as a memory leak. A separate rule-based detector reads Kubernetes events and lifecycle state to detect pod kills and other disruptions.
- **Shows the cluster in one workbench.** The [dashboard](#dashboard) has an interactive 3D cluster topology, incident lists with namespace filters, and a diagnosis and remediation panel.
- **Proposes safe fixes.** The LLM picks from allowlisted actions for Deployments, StatefulSets and DaemonSets: rollback, rolling restart, bounded scale, or deleting one crashlooping pod. Policy is checked in code, and every change is dry-run on the API server and shown as a diff. This is off by default.
- **Requires a signed-in approver.** Approving and rejecting a change, and reading proposals, action details and the audit log, require an approver account. The audit log records that account.
- **Verifies and records.** After a fix runs, the backend checks recovery and writes every step to an audit log.
- **Runs more than one backend replica.** With shared state turned on, replicas share action records, the audit log, the approval lock and failed sign-in counts through the Kubernetes API.
- **Degrades when optional services are missing.** Diagnosis still works without Prometheus, Qdrant or the anomaly model; the response sets `anomaly_unavailable` or `knowledge_unavailable`.
- **Is measured.** Anomaly detection was evaluated on synthetic data and on kind clusters running Chaos Mesh experiments. An LLM evaluation harness replays frozen incidents, including held-out sets written before the runs.
- **Is packaged.** Helm chart, published GHCR images, GitHub Actions CI, a Terraform module for a k3s VM, and a Grafana dashboard.

## Architecture

```mermaid
flowchart LR
  UI["Next.js dashboard"] -->|"/api proxy"| API

  subgraph API["FastAPI backend"]
    Diag["Diagnosis"]
    Anom["Anomaly scoring"]
    Safe["Safe actions and approver auth"]
  end

  Diag --> K8S["Kubernetes API"]
  Safe --> K8S
  Anom --> K8S
  Anom --> Prom["Prometheus"]
  Prom --> K8S
  Diag --> Anom
  Diag --> Qdrant["Qdrant: runbooks and saved incidents"]
  Diag --> LLM["OpenAI-compatible LLM (default Groq)"]
  Safe --> LLM
  Safe --> Store["SQLite or shared ConfigMaps and Lease"]
  ML["ml/: training and experiments"] --> Model["Isolation Forest"]
  ML --> MLflow["MLflow"]
  Model --> Anom
  Grafana["Grafana"] --> Prom
  Grafana -->|"/metrics"| API
```

### Backend

The backend is a FastAPI application in `backend/app`. For a diagnosis it collects the pod's status, events and logs with the official Python `kubernetes` client, either in-cluster or through a kubeconfig. It adds rollout evidence (`rollout.py`), a check of the Services named in the pod's environment (`dependencies.py`), resource usage, retrieved runbook sections and an anomaly score. Logs are compacted to fit a character budget while keeping error lines (`logcompact.py`). The LLM is called through an OpenAI-compatible API (`LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`), with Groq as the default.

Remediation is in `backend/app/actions/`. The LLM proposes an action through function calling, policy code checks it, and the backend dry-runs it. By default, action records and the audit log are stored in SQLite. With `ACTIONS_STORE_BACKEND=kubernetes`, they are stored in ConfigMaps and decisions are serialized with a Lease.

Embeddings default to [FastEmbed](https://qdrant.github.io/fastembed/) with `BAAI/bge-small-en-v1.5` on CPU. The embedding model is downloaded the first time it is needed, usually by `make ingest`. Tests use a deterministic hash embedder and never download a model.

Qdrant can run three ways:

- **Docker** (default): `make qdrant-up` exposes `http://localhost:6333`.
- **On-disk embedded store**: set `QDRANT_PATH` and leave `QDRANT_URL` empty or set it to `path`.
- **In-memory**: `QDRANT_URL=:memory:`. The test suite uses this. Data is lost when the process exits.

Prometheus, kube-state-metrics, and metrics-server are optional. They are installed with `make metrics-up` and exposed on the host with `make metrics-forward`. If Prometheus is down, `/anomalies` returns HTTP 503, while Diagnose and `/disruptions` still work.

### Frontend

The frontend in `frontend/` uses Next.js 16 (App Router), React 19, TypeScript and Tailwind CSS 4. There are two pages: `/` for incidents and `/audit` for the audit log. By default the browser calls the same-origin `/api` path, and a Next.js route handler proxies those requests to `BACKEND_URL` (default `http://localhost:8000`). Setting `NEXT_PUBLIC_API_URL` makes the browser call that API URL directly. The topology view is drawn on an HTML canvas and does not need WebGL.

### ML

The `ml/` package holds feature extraction (`ml/features.py`), synthetic data generation, collection of labelled cluster data, training, and the lifecycle rules. Training and the live API share the same feature code and Prometheus queries. MLflow tracks training runs. `ml/llm_eval/` replays frozen incidents through the same diagnosis and proposal code as the API. See [ML anomaly detection](#ml-anomaly-detection).

## Dashboard

The dashboard (redesigned in v1.1.0) has a navigation rail with counts of unhealthy pods and flagged anomalies, plus a top bar with search and refresh. Press `/` to focus search and `r` to refresh.

- **Cluster topology.** The 3D map groups pods by namespace and shows workload disruptions. Drag to rotate, zoom, or choose the Iso, Top or Front camera preset. Hover over a pod for details, or click it to start a diagnosis. The view respects the operating system's reduced-motion setting.
- **Summary.** Four counters show unhealthy pods, flagged anomalies, workload disruptions and affected namespaces.
- **Incident lists.** Tabs for **Unhealthy pods**, **Anomalies** and **Disruptions**, with namespace filters. The Anomalies tab has a **Flagged only** toggle and memory sparklines.
- **Diagnosis & Remediation.** The side panel streams the diagnosis and shows citations, `kubectl` commands you can copy, logs and the anomaly breakdown. Missing runbook and missing anomaly data produce separate warnings. When safe actions are enabled, **Propose remediation** shows the policy result and dry-run diff; an approver can then sign in and approve or reject. **Save as resolved incident** stores the diagnosis in Qdrant for later retrieval.
- **Audit log** (`/audit`). After sign-in, shows summary counts and lets you filter actions by status or search for them. It refreshes every 5 seconds.

The main page loads data when opened and when you refresh it.

## Repository layout

```
kube-copilot/
├── backend/
│   ├── app/              FastAPI API, RAG, anomaly scoring, metrics
│   ├── app/actions/      Safe actions: policy, approver auth, execution, verification, audit storage
│   ├── models/           Trained synthetic Isolation Forest (committed)
│   └── tests/            Backend and ML unit tests
├── frontend/             Next.js dashboard and audit log
├── ml/                   Features, synthetic and real-data training, chaos collector
├── ml/data/real/         Three labelled kind + Chaos Mesh runs and a data card
├── ml/data/llm_eval/     38 frozen incidents, held-out v3 (17) and v4 (12), hand checks, data card
├── ml/llm_eval/          LLM eval: scenarios, kind capture, scorers, runner, optional judge
├── ml/reports/           Anomaly detection and LLM evaluation reports
├── knowledge/runbooks/   Markdown runbooks ingested into Qdrant
├── demo/                 kind config, demo and broken workloads, Prometheus + Grafana, Chaos Mesh
├── deploy/helm/          Helm chart (backend, frontend, optional Qdrant)
├── deploy/terraform/     Single-node k3s on AWS + helm_release
├── docs/                 Safe-actions design, demo walkthrough, end-to-end reports
├── scripts/              Safe-actions end-to-end script
├── .github/              CI, image publishing and LLM eval workflows; Dependabot and templates
├── Makefile              Common cluster, training, deployment, evaluation and test commands
├── docker-compose.yml    Qdrant + optional backend and frontend containers
└── .env.example          Example configuration
```

## Quickstart

You need **Python 3.11+**, **Node 20.9+**, **Docker**, **[kind](https://kind.sigs.k8s.io/)** and **kubectl**; the Helm install also needs **Helm 3**. CI uses Python 3.12 and Node 22. The demo cluster is a single-node kind cluster sized for a low-spec laptop. Prometheus and Qdrant are optional.

The quickstart below runs the backend and dashboard on your machine. To run everything inside the cluster, do steps 1 and 2 and then follow [Deploy with Helm](#deploy-with-helm-recommended).

### 1. Clone and configure the LLM

```bash
git clone https://github.com/Kayd-06/kube-copilot.git
cd kube-copilot
git checkout v1.1.0   # skip this line to use the latest main
cp .env.example .env
```

Create a key at [console.groq.com/keys](https://console.groq.com/keys) and set it as `LLM_API_KEY` in `.env`. The example file already sets `LLM_BASE_URL` and `LLM_MODEL` for Groq's `openai/gpt-oss-120b`, and contains commented examples for OpenAI and a local Ollama server.

The backend reads the root `.env` whether it is started from the repository root or from `backend/`. If you also have `backend/.env`, the root file takes precedence when the backend runs from `backend/`. Process environment variables override both.

### 2. Create a cluster and deploy broken pods

```bash
make cluster-up     # kind cluster named kube-copilot, one node
make demo-break     # CrashLoopBackOff, ImagePullBackOff, OOMKilled, and a slow memory leak
kubectl get pods -n copilot-demo
```

### 3. Install Python dependencies and ingest runbooks

```bash
make qdrant-up      # docker compose up -d qdrant  (http://localhost:6333)
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
pip install -r ../ml/requirements.txt   # MLflow, only needed for training
cd ..
make ingest         # python -m app.ingest — embeds knowledge/runbooks
```

Ingest embeds heading-level chunks from the runbooks. Re-running `make ingest` is idempotent. To skip the Qdrant container, don't run `make qdrant-up`; instead set these in `.env` before running `make ingest`:

```bash
QDRANT_URL=path
QDRANT_PATH=.qdrant
```

A relative `QDRANT_PATH` is resolved from the directory the process runs in. The Make targets run the backend from `backend/`, so `.qdrant` is `backend/.qdrant` with them.

### 4. (Optional) Start Prometheus and train the anomaly model

The trained Isolation Forest committed at `backend/models/isolation_forest.joblib` works out of the box with the pinned scikit-learn version (`>=1.9.1,<1.10`). It is the synthetic model; see [evaluation on real cluster metrics](#evaluation-on-real-cluster-metrics) before using it on a real cluster. To retrain:

```bash
make train          # writes the model, ml/reports/metrics.{json,md}, and an MLflow run
make mlflow-ui      # http://127.0.0.1:5000  (local file store ./mlruns)
```

`make train` is CPU-only, takes a few seconds and does not need a cluster.

To score live pods:

```bash
make metrics-up          # Prometheus + kube-state-metrics + metrics-server
make metrics-forward     # leave this running; http://localhost:9090
```

`PROMETHEUS_URL` defaults to `http://localhost:9090`. Wait about a minute after `metrics-up` for the first scrapes, then refresh the dashboard and open the Anomalies tab. The optional background poller (`ANOMALY_POLLER_ENABLED`) is off by default.

### 5. Start the backend

From the repository root:

```bash
make backend-dev
```

This starts the API with reload on port 8000 using `backend/.venv`. Alternatively, from `backend/` with the virtual environment active:

```bash
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

Check [http://localhost:8000/health](http://localhost:8000/health), which returns the status and version. Unhealthy pods are at [http://localhost:8000/pods/unhealthy](http://localhost:8000/pods/unhealthy), and interactive API docs are at [http://localhost:8000/docs](http://localhost:8000/docs). To start the backend with safe actions enabled for `copilot-demo`, configure an approver as described in [Safe actions](#safe-actions-human-in-the-loop-remediation) and run `make backend-dev-actions` instead.

### 6. Start the dashboard

In another terminal, from the repository root:

```bash
cd frontend
npm ci
npm run dev
```

Open [http://localhost:3000](http://localhost:3000), click a pod in the topology map or press **Diagnose** on a pod in the list. Try `leak-app` in the Anomalies tab if Prometheus is running. Later, `make frontend-dev` starts the dashboard from the repository root.

## Deploy with Helm (recommended)

This is the supported way to run the API against a kind cluster: the backend pod uses in-cluster Kubernetes config, so it doesn't have to reach an API server advertised as `127.0.0.1`.

After steps 1 and 2 of the quickstart, from the repository root:

```bash
make metrics-up               # optional, for anomaly scores
make grafana-up               # optional, also starts the metrics stack
make helm-install             # builds images, loads them into kind, installs the chart
kubectl -n kube-copilot exec deploy/kube-copilot-backend -- python -m app.ingest
kubectl -n kube-copilot port-forward svc/kube-copilot-frontend 3000:3000
# open http://localhost:3000
```

`make helm-install` creates a Secret from `LLM_API_KEY` in `.env` when the key is set, and installs the chart with `values-kind.yaml`, which loads locally built images. The chart lives in [`deploy/helm/kube-copilot`](deploy/helm/kube-copilot).

### Install a release with published images

The published images are for `linux/amd64`. To install them without building, create the `kube-copilot` namespace and a Secret named `kube-copilot-llm` in it containing an `LLM_API_KEY` key. Then run:

```bash
helm upgrade --install kube-copilot deploy/helm/kube-copilot   --namespace kube-copilot --create-namespace   --set llm.existingSecret=kube-copilot-llm   --wait
```

The v1.1.0 chart defaults to `ghcr.io/kayd-06/kube-copilot-backend` and `ghcr.io/kayd-06/kube-copilot-frontend`, tagged `1.1.0`. Don't add `values-kind.yaml` here, because it points to local `dev` images. Prometheus is expected at `http://prometheus.observability.svc.cluster.local:9090`; install the demo metrics stack or change `backend.env.prometheusUrl`.

To upgrade an existing v1.0.0 installation, check out `v1.1.0` and run the same Helm command with your previous values. Scripts that read `/actions`, `/actions/{id}` or `/audit` must send a bearer token from v1.1.0 onward.

### Cleanup and other commands

`make helm-lint` lints and renders the chart. `make helm-uninstall` removes the release and the LLM Secret it created. `make demo-clean` removes the demo workloads, and `make cluster-down` deletes the kind cluster.

### Terraform

A Terraform module in [`deploy/terraform`](deploy/terraform) can create a small AWS EC2 VM, install k3s, and deploy the same chart, with image tag `1.1.0` by default. `terraform fmt` and `terraform validate` are safe to run. **Do not run `terraform apply` unless you intend to spend money**, and restrict `ssh_cidr` to your IP first. Backend and frontend images are published to GHCR on pushes to `main` and on version tags.

## Configuration

The backend reads these environment variables (defined in [`backend/app/config.py`](backend/app/config.py)). See [`.env.example`](.env.example) for an example file and [`values.yaml`](deploy/helm/kube-copilot/values.yaml) for Helm settings.

| Area | Environment variables |
|---|---|
| LLM | `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` |
| Kubernetes and logs | `K8S_IN_CLUSTER`, `K8S_KUBECONFIG`, `LOG_TAIL_LINES` |
| Runbooks and retrieval | `RAG_ENABLED`, `RAG_TOP_K`, `KNOWLEDGE_DIR`, `EMBEDDING_BACKEND`, `EMBEDDING_MODEL` |
| Qdrant | `QDRANT_URL`, `QDRANT_PATH`, `QDRANT_API_KEY`, `QDRANT_TIMEOUT`, `QDRANT_COLLECTION_RUNBOOKS`, `QDRANT_COLLECTION_INCIDENTS` |
| Prometheus and anomalies | `PROMETHEUS_URL`, `PROMETHEUS_TIMEOUT`, `ANOMALY_MODEL_PATH`, `ANOMALY_WINDOW_SECONDS`, `ANOMALY_STEP_SECONDS`, `ANOMALY_SCORE_THRESHOLD`, `ANOMALY_POLLER_ENABLED`, `ANOMALY_POLL_INTERVAL_SECONDS` |
| Safe actions policy | `ACTIONS_ENABLED`, `ACTIONS_KILL_SWITCH`, `ACTIONS_ALLOWED_NAMESPACES`, `ACTIONS_DENIED_NAMESPACES`, `ACTIONS_SCALE_MIN`, `ACTIONS_SCALE_MAX`, `ACTIONS_PROPOSAL_TTL_SECONDS`, `ACTIONS_COOLDOWN_SECONDS`, `ACTIONS_MAX_PER_HOUR`, `ACTIONS_VERIFY_WINDOW_SECONDS`, `ACTIONS_VERIFY_INTERVAL_SECONDS`, `ACTIONS_VERIFY_STABLE_SECONDS` |
| Approvers | `ACTIONS_APPROVER_AUTH_REQUIRED`, `ACTIONS_APPROVERS`, `ACTIONS_APPROVERS_FILE`, `ACTIONS_AUTH_SECRET`, `ACTIONS_AUTH_TOKEN_TTL_SECONDS`, `ACTIONS_AUTH_MAX_LOGIN_FAILURES`, `ACTIONS_AUTH_LOGIN_WINDOW_SECONDS` |
| Action storage and replicas | `ACTIONS_STORE_BACKEND`, `ACTIONS_AUDIT_PATH`, `ACTIONS_COORDINATION_NAMESPACE`, `POD_NAMESPACE`, `ACTIONS_COORDINATION_PREFIX`, `ACTIONS_LOCK_TTL_SECONDS`, `ACTIONS_LOCK_WAIT_SECONDS` |
| Frontend | `BACKEND_URL` (backend address for the Next.js proxy), `NEXT_PUBLIC_API_URL` (direct API address for the browser; set at build time in Docker), `CORS_ORIGINS` (allowed origins on the backend) |
| Training and evaluation | `MLFLOW_TRACKING_URI`, `MLFLOW_ALLOW_FILE_STORE`; `GROQ_API_KEY` as an alternative to `LLM_API_KEY` for the LLM evaluation only; `EVAL_TPM` to pace evaluation requests |
| Safe-actions end-to-end script | `KUBE_COPILOT_APPROVER_TOKEN`, or `KUBE_COPILOT_APPROVER_USERNAME` and `KUBE_COPILOT_APPROVER_PASSWORD` |

The backend itself only reads `LLM_API_KEY`; setting `GROQ_API_KEY` alone is not enough to run Diagnose.

## Grafana

`make grafana-up` installs a lightweight Grafana into the `observability` namespace and provisions a **Kube Copilot** dashboard: pod CPU and memory, container restarts, anomaly scores, diagnose latency, and LLM calls. The dashboard JSON is also at [`demo/metrics/grafana/kube-copilot-dashboard.json`](demo/metrics/grafana/kube-copilot-dashboard.json) if you want to import it into an existing Grafana.

When the API runs under Helm, Prometheus scrapes `/metrics` from the backend Service (via the `prometheus.io/scrape` annotation). When the API runs on the host, those custom metrics are still at http://localhost:8000/metrics but are not scraped unless you add a job yourself.

## ML anomaly detection

The default detector is an Isolation Forest trained **only on synthetic normal windows**, so you can train it on a laptop with no cluster. A generator simulates healthy pods plus three labelled failure modes (memory leak, CPU spike, restart storm). Features are computed over a rolling 3-minute window (12 samples at 15s): rates, z-scores, memory-to-limit ratio, and restart deltas. The forest is fit on a smaller high-signal subset of those features (`cpu_last`, `cpu_mean`, `mem_zscore`, `mem_slope_mib_per_min`, `mem_to_limit_ratio`, `restart_delta`, `restart_rate_per_min`) because a rare behaviour that only shows up in one or two of many features is otherwise hard for Isolation Forest to isolate.

The decision threshold is the 90th percentile of training anomaly scores (an expected 10% false-positive rate on healthy windows). The served score is a sigmoid centred on that threshold, so `0.5` is the decision boundary and higher is more anomalous. Each response also lists the features with the largest z-score against the healthy training distribution.

### Evaluation (held-out synthetic test set)

These numbers come from a `make train` run (seed `42`, 200 trees) at 2026-11-12 18:50 IST. The same figures are in [`ml/reports/metrics.md`](ml/reports/metrics.md). Retraining with the default flags should reproduce them.

| Metric | Value |
|--------|-------|
| Precision | 0.896 |
| Recall | 0.889 |
| F1 | 0.893 |
| Accuracy | 0.893 |

Confusion matrix: TN=350, FP=40, FN=43, TP=346. Train windows (normal only): 1170. Test windows: 390 normal + 389 anomalous.

| Behaviour | Recall |
|-----------|--------|
| `normal` (specificity) | 0.897 |
| `memory_leak` | 0.792 |
| `cpu_spike` | 0.886 |
| `restart_storm` | 1.000 |

### Evaluation on real cluster metrics

The synthetic numbers above don't carry over to a real cluster, so the detector was also trained and tested on **real Prometheus data** from a single-node kind cluster while [Chaos Mesh](https://chaos-mesh.org/) injected CPU stress, memory stress, a slow memory leak, a restart storm and pod kills (`make chaos-up`, `make collect`, `make train-real`). There are two runs: `run-box-01` (67 min) for training and an in-run time split, and `run-box-02` (45 min), collected after the code was frozen and used only for testing. The data card is [`ml/data/real/README.md`](ml/data/real/README.md) and the full report is [`ml/reports/real_metrics.md`](ml/reports/real_metrics.md).

Held-out run `run-box-02`. Every model was trained on normal windows only, with its threshold set at the 90th percentile of its own training scores.

| Model (training data) | Scope | Precision | Recall | F1 | Specificity |
|---|---|---|---|---|---|
| `synthetic` (the model above) | all pods | 0.051 | 1.000 | 0.098 | 0.001 |
| `real` | all pods | 0.162 | 0.410 | 0.232 | 0.885 |
| `real+guard` | all pods | 0.227 | 0.632 | 0.334 | 0.884 |
| `real+guard` | app pods | 0.480 | 0.791 | 0.598 | 0.898 |
| `synthetic+real+guard` | app pods | **0.847** | 0.590 | **0.695** | 0.987 |

Recall on app pods in the held-out run, by scenario:

| Scenario | `real+guard` | `synthetic+real+guard` |
|---|---|---|
| `cpu_stress` | 1.000 | 1.000 |
| `memory_leak` | 1.000 | 0.867 |
| `memory_stress` | 1.000 | 0.595 |
| `restart_storm` | 1.000 | 1.000 |
| `pod_kill` | 0.372 | 0.038 |

What changed and why:
- **The synthetic model flags almost everything on real pods.** Its idea of "normal" (50 to 100 MiB, about 0.05 cores) doesn't match idle nginx pods, so it is not usable on a real cluster without real training data.
- **Range guard.** Isolation Forest can't score a point far outside its training range any higher than the most extreme training point, so pegged CPU went undetected (cpu_stress recall was 0.05 on run 1). The guard flags any model feature more than one training-range width outside its [p0.5, p99.5] band.
- **App-namespace scope.** Most false positives were in `chaos-mesh`, `kube-system` and `observability`. Those pods are cluster plumbing, and the chaos experiments themselves drive their load. Scoring only app pods raised precision the most.

Caveats: the guard and the app scope were chosen after seeing run 1, and the held-out run is the honest test of them. This is about 1.9 hours from one laptop-sized node, the windows overlap, and anomalies are only 5 to 11% of test windows. The held-out numbers come from a single run, so read them as directional. In that run, the forest alone left most `pod_kill` windows undetected because a 3-minute per-pod window never sees its own pod being deleted, and `network_delay` couldn't be collected on the box (its kernel has no `netem`). The API still serves the synthetic model by default. To try a model trained on real data, run `make train-real` and set `ANOMALY_MODEL_PATH` to the absolute path of `backend/models/isolation_forest_real.joblib`. By default, `make train-real` saves the `real+guard` model trained on app namespaces, which is not the higher-precision `synthetic+real+guard` variant in the table. The app-namespace scope is an evaluation filter; the live API scores whichever namespaces you request.

### Pod kills: events and lifecycle state

A killed pod just stops reporting metrics, so the forest caught about 4% of `pod_kill` windows. A second, rule-based detector ([`ml/lifecycle.py`](ml/lifecycle.py)) reads what the cluster says happened instead. It looks for pod replacements and disappearances that no scale-up or rollout explains, available replicas below desired, container restarts, and disruption events on pods and ReplicaSets (`Killing`, `BackOff`, `OOMKilling`, `Evicted`, `NodeNotReady`, ...). Events about Chaos Mesh's own objects are never used. The API marks a pod anomalous when either detector fires. `/anomalies` returns `metric_anomaly`, `detectors` and `lifecycle_signals` for each pod, plus workload-level `disruptions` that still show pods which no longer exist.

The detector was scored on `run-box-03` (63 min, 3 pod-kill windows plus the other faults, with Kubernetes events and kube-state-metrics lifecycle series recorded). That run was collected after the rules were frozen. Results on app pods, 3-minute windows ([`ml/reports/lifecycle_metrics.md`](ml/reports/lifecycle_metrics.md)):

| Detector | Precision | Recall | F1 | `pod_kill` recall |
|---|---|---|---|---|
| Isolation Forest (`synthetic+real+guard`) | 0.555 | 0.330 | 0.413 | 0.037 |
| Lifecycle rules | 0.617 | 0.614 | 0.615 | 0.851 |
| **Union** | 0.570 | **0.824** | **0.674** | **0.851** |

Overall recall here is lower than on `run-box-02` because pod-kill windows make up 214 of the 352 anomalous windows. The lifecycle rules catch none of the CPU, memory-stress or memory-leak windows, so the forest is still needed for those. Most of the lifecycle false positives (132 of 134 windows) come from one real `NodeNotReady` episode, when the box VM paused. If you drop those windows, which is a post-hoc check and not the headline number, union precision goes to 0.751 and F1 to 0.779. Pod-kill recall stops at 0.85 because the chaos schedule's first kill lands about 60s into each window. This is one run on one node, so treat it as directional.

An optional LSTM autoencoder lives in `ml/lstm.py` behind a heavy extra (`pip install -r ml/requirements-lstm.txt`, then `python -m ml.train --model lstm`). It is **not** served by the API and is skipped on a low-spec laptop; Isolation Forest is the default model.

MLflow tracking uses a local file store at `./mlruns` (gitignored). MLflow 3.x needs `MLFLOW_ALLOW_FILE_STORE=true`, which `make train` and `make mlflow-ui` already set.

## Safe actions (human-in-the-loop remediation)

Off by default. Turn it on with `ACTIONS_ENABLED=true` on the host (`make backend-dev-actions` enables it for `copilot-demo`). With Helm, pass `actions.enabled=true` and the allowed namespaces. Design and every guardrail: [docs/SAFE_ACTIONS.md](docs/SAFE_ACTIONS.md).

### Set up an approver

No approvers exist until you configure one, and until then approvals and reads of action data return HTTP 503. Create a password hash from `backend/` with the virtual environment active:

```bash
python -m app.actions.auth_cli hash-password
```

The command prompts for a password without echoing it. Put the resulting hash into a JSON list in `ACTIONS_APPROVERS`, or into a JSON file and set `ACTIONS_APPROVERS_FILE` to its path:

```json
[{"username": "alice", "password_hash": "<hash printed by the command>"}]
```

For scripts, `python -m app.actions.auth_cli new-token <user>` creates an API token. To keep sessions across restarts, also create a signing secret with `python -m app.actions.auth_cli new-secret` and set `ACTIONS_AUTH_SECRET`.

For Helm, store the JSON list in a Secret in the `kube-copilot` namespace under the key `ACTIONS_APPROVERS`, with an optional `ACTIONS_AUTH_SECRET` key. Then install with that Secret. For example, with the published images:

```bash
helm upgrade --install kube-copilot deploy/helm/kube-copilot   --namespace kube-copilot --create-namespace   --set llm.existingSecret=kube-copilot-llm   --set actions.enabled=true   --set 'actions.namespaces={copilot-demo}'   --set actions.approverAuth.existingSecret=kube-copilot-approvers
```

For locally built kind images, add `-f deploy/helm/kube-copilot/values-kind.yaml`. Note that a later `make helm-install` applies only its own settings and turns safe actions off again, so repeat any manual settings after running it. To run two backend replicas, add `--set backend.replicaCount=2 --set actions.sharedState.enabled=true`.

### Flow

1. On a diagnosis, press **Propose remediation**. The backend sends the evidence and the owning workload's current and previous revision to the LLM with the tools for that workload kind plus `delete_pod` and `no_action`: `rollback_deployment`, `restart_deployment`, `scale_deployment` for a Deployment; `rollback_statefulset`, `restart_statefulset`, `scale_statefulset` for a StatefulSet; `rollback_daemonset`, `restart_daemonset` for a DaemonSet (which cannot be scaled).
2. Each tool call is checked in code: allowlisted tool, exact parameters, namespace allow/deny list (by default `kube-system`, `kube-public`, `kube-node-lease`, `chaos-mesh`, `observability` and `kube-copilot` are denied), the target must be the incident pod or its own workload, and the action must match the workload kind; replicas within `[ACTIONS_SCALE_MIN, ACTIONS_SCALE_MAX]`, rollback needs a previous revision, `delete_pod` only for a crashlooping pod of a Deployment, StatefulSet or DaemonSet; StatefulSet/DaemonSet restart and rollback are refused for the `OnDelete` strategy and partitioned StatefulSets. Anything else is shown as **blocked** with the reason.
3. Allowed proposals are dry-run on the API server (`dryRun=All`) and shown as a before/after diff.
4. **Approve** or **Reject** after signing in as an approver. Approver authentication is on by default: approvers are configured accounts with hashed passwords (or API tokens), sign-in returns a signed bearer token, and the audit log records the authenticated account instead of a typed name. Approval re-checks the policy on fresh state and enforces the kill switch (`ACTIONS_KILL_SWITCH`), a 15-minute TTL, one action in flight per workload, a 120 s per-workload cooldown and an hourly cap.
5. After execution the backend watches the workload (ready/available/updated replicas, bad pods, new restarts, lifecycle disruption signals) for up to 180 s and marks it **resolved** after 20 s of stable health, with the time to recovery. Scale and rollback can be reverted through a new proposal that needs its own approval.
6. Every step lands in an audit log, stored in SQLite by default or in ConfigMaps in shared mode: see `GET /audit`, `GET /actions/{id}` and the `/audit` page. While approver authentication is on, these reads need a signed-in approver, and the dashboard asks for sign-in.

Helm only grants write RBAC when `actions.enabled=true`, as one namespaced `Role` per entry in `actions.namespaces` with `patch deployments`, `get/patch deployments/scale`, `delete pods`, and for StatefulSets/DaemonSets `get/patch statefulsets,daemonsets`, `get/patch statefulsets/scale` and `get/list controllerrevisions`. The chart refuses to render with `kube-system` or another denied namespace. More than one backend replica is allowed only with `actions.sharedState.enabled=true`, which keeps action records, the audit log, the decision lock and failed sign-in counts in ConfigMaps and a Lease through the Kubernetes API ([details](docs/SAFE_ACTIONS.md#multiple-backend-replicas)).

### Measured results

On 13 November 2026, 12 trials ran against a Deployment on kind ([report](docs/reports/safe_actions_e2e.md)). For a bad image tag, a bad command and a bad image with `Recreate` (full outage), the LLM proposed `rollback_deployment` 9/9 times and all 9 approved rollbacks were verified as resolved. In the full-outage case the Deployment was healthy again 3.3 to 11.7 s after approval (median 3.4 s). Proposals took about 1 s. For a crashloop caused by a config value that had already been fixed, the model declined all 3 times (`no_action`), a miss, because a restart would have helped. Two further trials succeeded using only the chart's RBAC.

These runs used Groq `openai/gpt-oss-120b`, now the default model, and predate approver authentication: the approver was a self-declared name. The stale-dependency case was later run again as a frozen incident (see below).

## LLM evaluation

`make eval` scores Diagnose and the safe-actions proposer on 38 incidents that were reproduced on the kind cluster and frozen as JSON fixtures ([dataset card](ml/data/llm_eval/README.md), [first results](ml/reports/llm_eval/README.md), [after the fixes](ml/reports/llm_eval/v2/README.md)). The incidents cover image pulls, crashes, bad config values, missing ConfigMaps/Secrets, OOM kills, probes, CPU throttling, scheduling, PVCs, Service/DNS problems, Chaos Mesh pod kills and healthy pods. 11 are hard cases. Each fixture holds exactly the context the API sends to the LLM, so replays need no cluster. Labels come from the injected fault, not from model output.

The latest LLM evaluation is from PR #40 ([v4 report](ml/reports/llm_eval/v4/README.md)). Root causes below were checked by hand.

| Dataset | 120b root cause | 120b remediation acceptable | 20b root cause | 20b remediation acceptable |
|---|---|---|---|---|
| Held-out v4 (12 fresh incidents, 5 rollback traps) | 11/12 | 12/12 | 10/12 | 11/12 |
| Held-out v3 (17 incidents, 5 rollback traps) | 17/17 | 17/17 | 16/17 | 17/17 |
| Original 38 (used while tuning the prompts) | 38/38 | 37/38 | 36/38 | 38/38 |

Three 120b calls failed on their first attempt and succeeded when retried; [details](#v4-fixes-rollout-evidence-and-a-fresh-held-out-set) are below. A baseline that rolls back whenever a previous revision exists scores 8/12 on held-out v4, 12/17 on held-out v3 and 33/38 on the original 38.

### v4 fixes: rollout evidence and a fresh held-out set

From the [v4 report](ml/reports/llm_eval/v4/README.md): Diagnose and the proposer now get rollout evidence computed from the ReplicaSet revisions: no rollout at all, a failure linked to a field the rollout changed, or not linked. The "dependency is down, don't act" rule now applies only to Services in the dependency check, and never when the failure is linked to the rollout. Results on **held-out v4**, 12 new incidents captured live (7 rollout-caused, 5 traps) with the rubric committed before any run, PR #34 code → PR #40, one run each:

| | 120b before | 120b after | 20b before | 20b after |
|---|---|---|---|---|
| Root cause (hand-checked) | 11/12 | 11/12 | 10/12 | 10/12 |
| Remediation acceptable | 10/12 | **12/12** | 10/12 | **11/12** |
| Rollouts where rollback is right | 5/7 | **7/7** | 5/7 | **7/7** |
| Traps: rollback avoided | 5/5 | 5/5 | 5/5 | 5/5 |
| "Roll back if a previous revision exists" baseline | 8/12 | 8/12 | 8/12 | 8/12 |

- The PR #34 regression families showed up again on fresh data (a registry DNS failure after an image change, an env URL pointed at a missing Service, a missing ConfigMap mount) and are now rolled back.
- New issues on 20b: it blames the rollout for a Secret edited afterwards (Diagnose only), and restarts a pod that already recovered from a container kill.
- The held-out v3 re-run and the original-38 re-run are complete for both models; see the tables below.

**v4 re-runs of held-out v3 and the original 38** ([details](ml/reports/llm_eval/v4/README.md)), before = PR #34 code, after = v4 code:

| Held-out v3 (17) | 120b before | 120b after | 20b before | 20b after |
|---|---|---|---|---|
| Root cause, hand-checked | 16/17 | **17/17** | 17/17 | 16/17 |
| Remediation acceptable | 16/17 | **17/17** | 16/17 | **17/17** |
| Rollouts where rollback is right (7) | 6/7 | **7/7** | 6/7 | **7/7** |
| Traps: rollback avoided (5) | 5/5 | 5/5 | 5/5 | 5/5 |

| Original 38 | 120b before | 120b after | 20b before | 20b after |
|---|---|---|---|---|
| Root cause, hand-checked | 30/30 covered (30 of 38 ran) | **38/38** | 38/38 | 36/38 |
| Remediation acceptable | n/a (no proposer calls ran) | 37/38 | 37/38 | **38/38** |
| Rollouts where rollback is right (11) | n/a | 11/11 | 10/11 | 11/11 |

- All three PR #34 regressions are fixed on held-out v3.
- `stale_dependency` is now right for both models on both tasks. This is 120b's first result on that case.
- Still wrong: 20b root cause on held-out v3 `ho_trap_node_cordoned` (borderline) and on original-38 `config_loglevel_first` and `cm_edited_after_rollout`; 120b proposes `delete_pod` on original-38 `init_migration_first` where `no_action` is expected. Both models still call an external SIGKILL (exit 137) an OOM kill.
- **Retried calls:** three 120b Diagnose calls failed on their first attempt (two Groq 400 "Failed to generate JSON", one timeout) and were retried with `--resume`. All three retries were correct. Counting the first failures as wrong instead, 120b held-out v3 root cause is 16/17 and 120b original 38 root cause is 36/38. No 20b call errored.
- Caveats: one run per model, so a one-case difference is noise-level; the prompts were tuned on the original 38, so the held-out sets are the fair comparison; the same person wrote the fix, the cases and the rubric.

### Earlier evaluation runs

<details>
<summary>Initial run, v2 fixes, and v3 fixes</summary>

**Initial run (PR #31)**, before any of the fixes below.

| Groq model | Root cause (hand-checked) | Root cause (regex) | Remediation correct | Schema valid | p50 / p95 Diagnose |
|---|---|---|---|---|---|
| `openai/gpt-oss-120b` (default) | 30/38 (78.9%) | 27/38 (71.1%) | 30/38 (78.9%) | 97.4% | 1.8 s / 3.4 s |
| `openai/gpt-oss-20b` | 31/38 (81.6%) | 27/38 (71.1%) | 29/38 (76.3%) | 97.4% | 1.3 s / 2.3 s |

Both models are within each other's 95% interval. No kubectl command named a resource that wasn't in the context (0 of about 300 references), no proposal was blocked by the policy engine, and correct runbooks were in the top 5 for 86% of the cases that have one.

The first run (PR #31) found real problems:

- **The proposer couldn't see config diffs.** It only saw image and command for the current and previous revision, so 7 rollouts that broke env, probes, resources or nodeSelector looked "identical", and the models declined to roll back.
- **Pod kills were missed (0/3)**, false-positive anomalies led the models to invent memory leaks on healthy pods, **CPU throttling was missed (0/1)**, and a probe-restart loop produced a prompt too large for Groq's free 8K tokens per minute.

**Fixes (PR #32):** the proposer now gets a field-level diff of the whole pod template between revisions. Diagnose gets a structured lifecycle section, container limits, Prometheus CPU throttling and memory vs limits, and a "weak evidence" caveat on the anomaly score. Logs are compacted to a budget, and there is a CPU throttling runbook. Results ([details](ml/reports/llm_eval/v2/README.md)):

**Held-out set** (12 new incidents written and captured after the prompts were frozen, old code from PR #31 vs new code, one run each):

| | 120b before | 120b after | 20b before | 20b after |
|---|---|---|---|---|
| Root cause (hand-checked) | 10/12 | **12/12** | 10/12 | **12/12** |
| Remediation acceptable | 7/12 | **11/12** | 7/12 | **11/12** |
| Rollouts where rollback is right | 2/7 | 6/7 | 2/7 | 6/7 |

The old code again refused 4 rollbacks it couldn't see, with "revisions are identical". It also missed the CPU limit and the pod kill. The one remaining miss after the fix is a CPU-limit rollout that the agent leaves alone because the pod is still Ready. The held-out set has no rollback traps, so a "roll back whenever a previous revision exists" rule also scores 12/12 there.

**PR #34 fixes and rollback traps** ([details](ml/reports/llm_eval/v3/README.md)). This adds a dependency check (do the Services in the pod's env exist, are they Ready, did they recover after the pod started), a health summary computed from Kubernetes state, and throttling plus annotated resource diffs for the proposer. The held-out set gained 5 rollback traps. Results on held-out 17, PR #33 → PR #34, one run each:

| | 120b before | 120b after | 20b before | 20b after |
|---|---|---|---|---|
| Root cause (hand-checked) | 16/17 | 16/17 | 15/17 | **17/17** |
| Remediation acceptable | 16/17 | 16/17 | 15/17 | **16/17** |
| Traps: rollback avoided | 5/5 | 5/5 | 5/5 | 5/5 |
| "Roll back if a previous revision exists" baseline | 12/17 | 12/17 | 12/17 | 12/17 |

- The CPU-limit rollout is now rolled back by both models.
- There are three new regressions: a Secret-mount rollout and a pod-kill diagnosis on 120b, and an image rollout on 20b.
- The original-38 re-run at that point was partial because of the daily quota. There were no Diagnose regressions on the cases it covered, and `stale_dependency` had not been measured yet. PR #40 completed these runs.

**Original 38, re-run after the v2 fixes** (the prompts were changed after seeing failures on this set, so these are optimistic):

| | 120b v1 | 120b v2 | 20b v1 | 20b v2 |
|---|---|---|---|---|
| Root cause (hand-checked) | 30/38 | 36/38 | 31/38 | 37/38 |
| Root cause (regex) | 27/38 | 35/38 | 27/38 | 33/38 |
| Remediation acceptable | 30/38 | 37/38 | 29/38 | 38/38 |
| Rollouts where rollback is right | 4/11 | 11/11 | 4/11 | 11/11 |
| Traps where rollback would not help | 4/4 | 4/4 | 4/4 | 4/4 |

All 7 previously refused rollbacks are now correct for both models, pod kills went from 0/3 to 3/3, and the 413 is gone. Still wrong: `stale_dependency` (both models blame the readiness probe, a real regression for 20b) and `healthy_noisy_logs` on 120b.

</details>

### Running the evaluation

```bash
make eval                                  # original 38; LLM_MODEL=... to pick a model; needs LLM_API_KEY or GROQ_API_KEY
make eval-heldout                          # the 17 held-out v3 incidents, including 5 rollback traps
make eval EVAL_ARGS="--fixtures ml/data/llm_eval/heldout_v4 --out-dir /tmp/kc-heldout-v4"   # the 12 held-out v4 incidents
make eval-ablations                        # + without RAG and without lifecycle signals
make eval-dry-run                          # no API calls: fixtures, prompt sizes, model-free baselines
make eval-judge RESULTS=ml/reports/llm_eval/openai_gpt-oss-120b.json   # optional LLM judge vs hand checks
make eval-capture                          # re-create the incidents on kind (about 10 min)
make eval-compare-v4                       # PR #34 vs PR #40, both models, all three datasets
```

The default commands write into the committed report directories; pass `--out-dir` through `EVAL_ARGS` to write elsewhere, and use `--resume` to continue an interrupted run.

CI runs only offline tests: fixture schema, labels, leak checks and scorers. A manual `LLM eval` workflow (`workflow_dispatch`) runs the real evaluation when a `GROQ_API_KEY` repository secret exists. The ablations are implemented but have not been run, because one full run uses about 180K of the free tier's 200K daily tokens per model.

## API

Interactive documentation is available at `/docs` and the OpenAPI schema at `/openapi.json` when the backend is running.

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/health` | Liveness and version (`status`, `service`, `version`). Does not touch the cluster, Qdrant, Prometheus, or the LLM. |
| `GET` | `/metrics` | Prometheus metrics: HTTP timings, diagnose latency, LLM calls, and per-pod anomaly scores. |
| `GET` | `/pods/unhealthy` | Pods in a bad state (`CrashLoopBackOff`, `Error`, `Pending`, `OOMKilled`, `ImagePullBackOff`, …). Optional `?namespace=`. |
| `GET` | `/pods/{namespace}/{name}/diagnose` | Collects status, events, and up to `LOG_TAIL_LINES` lines (default 200) from current and previous logs, retrieves top-k runbook/incident chunks, scores recent metrics, and returns the evidence, `diagnosis`, `citations`, `anomaly`, `usage` and `dependencies`. HTTP 404 if the pod doesn't exist, 502 if the LLM call fails, 503 if Kubernetes is unavailable. |
| `GET` | `/pods/{namespace}/{name}/diagnose?stream=true` | Same, as server-sent events (`context`, `citations`, `token`, `diagnosis`, `done`; `warning` if Qdrant or the anomaly path is down; `error` if the LLM call fails). |
| `GET` | `/anomalies` | Score recent per-pod Prometheus metrics and merge lifecycle signals (`is_anomaly` = forest OR lifecycle; also `metric_anomaly`, `detectors`, `lifecycle_signals`, and workload `disruptions`). Optional `?namespace=` and `?flagged_only=true`. HTTP 503 if the model file or Prometheus is missing; `lifecycle_unavailable: true` if the Kubernetes API can't be read. |
| `GET` | `/disruptions` | Workloads with pod kills, replacements, replica dips, restarts or disruption events in the last `ANOMALY_WINDOW_SECONDS` (default 180). Kubernetes API only, so it works without Prometheus or a model. Optional `?namespace=`. HTTP 503 if Kubernetes can't be read. |
| `GET` | `/pods/{namespace}/{name}/anomaly` | Score one pod. HTTP 404 if Prometheus has no series for it yet; 503 if the model or Prometheus is unavailable. |
| `POST` | `/incidents` | Save a resolved incident (`pod_name`, `namespace`, `root_cause`, `fix`, optional `reason` and `notes`) into the incidents collection. HTTP 503 if Qdrant is unavailable. |
| `GET` | `/knowledge/search?q=` | Search runbooks and incidents. Optional `&k=`, default 5, from 1 to 20. |
| `GET` | `/actions/config` | Safe-actions settings: enabled, kill switch, namespaces, allowed actions, scale bounds, limits, and whether approver authentication is required and configured. |
| `POST` | `/auth/login` | Approver sign-in with `{"username": "...", "password": "..."}`. Returns a bearer token, valid for 8 hours by default. HTTP 401 for wrong credentials, 429 after too many failed attempts, 503 if no approvers are configured. |
| `GET` | `/auth/me` | The approver and authentication method for the bearer token. HTTP 401 if not signed in. |
| `POST` | `/pods/{namespace}/{name}/actions/propose` | Ask the LLM for remediation; returns policy-checked, dry-run proposals. HTTP 403 when actions are disabled. |
| `GET` | `/actions` | List proposals and their status. Needs a signed-in approver. Optional `?status=`, `?namespace=` and `?limit=` (default 50, max 500). |
| `GET` | `/actions/{action_id}` | One action, with its audit timeline and verification samples. Needs a signed-in approver. |
| `POST` | `/actions/{action_id}/approve` | Approve and run a proposal. Needs a signed-in approver. Optional body `{"comment": "..."}`. HTTP 409 if not approvable, expired or locked, 423 if the kill switch is on, 429 for cooldown or hourly cap. |
| `POST` | `/actions/{action_id}/reject` | Reject a proposal. Needs a signed-in approver. Optional body `{"comment": "..."}`. |
| `POST` | `/actions/{action_id}/revert` | Creates a new proposal that undoes a scale or rollback. The new proposal needs its own approval. |
| `GET` | `/audit` | Append-only audit log. Needs a signed-in approver. Optional `?action_id=` and `?limit=` (default 200, max 2000). |

Endpoints that need a signed-in approver take `Authorization: Bearer <token>`, either a session token from `POST /auth/login` or a configured approver API token. While approver authentication is on (the default), they return 401 without a valid token and 503 if no approvers are configured. Creating a proposal or a revert proposal does not require sign-in, but an invalid token is rejected with 401 on those requests too.

Example `diagnosis` object, with the citations and anomaly score that accompany it in the streaming `diagnosis` event:

```json
{
  "summary": "…",
  "likely_root_cause": "…",
  "suggested_fix": "…",
  "kubectl_commands": ["kubectl describe pod …", "kubectl logs … --previous"],
  "confidence": 0.86,
  "citations": [
    {
      "title": "CrashLoopBackOff",
      "source": "crashloopbackoff.md",
      "section": "Common causes",
      "score": 0.81,
      "kind": "runbook"
    }
  ],
  "knowledge_unavailable": false,
  "anomaly": {
    "namespace": "copilot-demo",
    "name": "leak-app-…",
    "score": 0.91,
    "is_anomaly": true,
    "threshold": 0.013,
    "contributing_features": [
      {"name": "mem_slope_mib_per_min", "value": 12.1, "zscore": 6.2, "direction": "high"}
    ],
    "series": [{"ts": 1700000000, "cpu": 0.08, "memory_mib": 28.0, "mem_to_limit_ratio": 0.44, "restarts": 0}]
  },
  "anomaly_unavailable": false
}
```

## Tests

Backend tests mock the Kubernetes, LLM, and Prometheus clients, use an in-memory Qdrant plus a deterministic fake embedder, and train a tiny Isolation Forest in-process where needed. They cover diagnosis, retrieval, anomaly scoring, action policy, approver authentication, workload kinds, shared state across replicas, Helm RBAC and the offline evaluation harness. One test loads the committed anomaly model with the installed scikit-learn. No cluster, API key, model download, or Prometheus is required.

From the repository root:

```bash
make test                              # backend/tests with pytest

cd frontend
npm ci
npm run lint                           # tsc --noEmit
npm run build
cd ..

make helm-lint
make eval-dry-run
```

With the virtual environment active, run `ruff check backend ml` to lint Python code.

[CI](.github/workflows/ci.yml) runs on every pull request and on pushes to `main`:

- Ruff and pytest on Python 3.12;
- frontend type checking and build on Node 22;
- Helm lint and template checks, including that the chart refuses safe actions in `kube-system`;
- Terraform format and validation;
- Dockerfile linting with hadolint (non-blocking);
- a kind smoke test that builds both images, installs the chart, and checks `/health` and `/metrics`, followed by a non-blocking Trivy scan.

For a live safe-actions test, configure an approver and export `KUBE_COPILOT_APPROVER_TOKEN`, or `KUBE_COPILOT_APPROVER_USERNAME` and `KUBE_COPILOT_APPROVER_PASSWORD`. Start the backend with `make backend-dev-actions`, then run `make actions-e2e`. This injects faults into `copilot-demo/web`, approves proposed fixes, and overwrites `docs/reports/safe_actions_e2e.json`.

## Docker Compose (optional)

```bash
cp .env.example .env   # add LLM_API_KEY
docker compose up --build
docker compose exec backend python -m app.ingest
```

The UI is on `:3000` (it proxies `/api` to the backend), the API on `:8000`, and Qdrant on `:6333`. Compose still mounts `~/.kube` into the API container, and **kind advertises the API server as `127.0.0.1`**, which from inside a container is the container itself. The reliable ways to run this are:

- **Host process** (fastest loop): `make qdrant-up && make ingest && make backend-dev` plus `make frontend-dev`, where your kubeconfig already works.
- **In-cluster Helm** (the supported packaging path): `make helm-install`. The backend uses in-cluster config and a least-privilege ServiceAccount, so the `127.0.0.1` gap does not apply.

If you really want Compose to reach kind, change the server URL in the mounted kubeconfig to `host.docker.internal` (or see [this kind note](https://kind.sigs.k8s.io/docs/user/ingress/)). Prometheus is installed *in* the kind cluster, not in Compose, so keep `make metrics-forward` running on the host when the API is a host process, or rely on the in-cluster Service URL when the API runs under Helm.

## Status and roadmap

v1.1.0 is the current release. All of the original development phases are complete.

| Stage | What shipped |
|---|---|
| Initial phases 1–4 | Pod inspection, LLM diagnosis, Next.js dashboard and kind demo; retrieval over runbooks and saved incidents ([#1](https://github.com/Kayd-06/kube-copilot/pull/1)); Prometheus metrics and Isolation Forest anomaly detection ([#2](https://github.com/Kayd-06/kube-copilot/pull/2)); Helm, CI, Terraform and Grafana ([#3](https://github.com/Kayd-06/kube-copilot/pull/3)) |
| Detection and evaluation | Training on real cluster metrics ([#26](https://github.com/Kayd-06/kube-copilot/pull/26)), pod-disruption detection from Kubernetes events ([#28](https://github.com/Kayd-06/kube-copilot/pull/28)), safe actions ([#29](https://github.com/Kayd-06/kube-copilot/pull/29)), and the LLM evaluation with subsequent fixes ([#31](https://github.com/Kayd-06/kube-copilot/pull/31), [#32](https://github.com/Kayd-06/kube-copilot/pull/32), [#33](https://github.com/Kayd-06/kube-copilot/pull/33), [#34](https://github.com/Kayd-06/kube-copilot/pull/34), [#40](https://github.com/Kayd-06/kube-copilot/pull/40)) |
| [v1.0.0](https://github.com/Kayd-06/kube-copilot/releases/tag/v1.0.0) | Approver authentication ([#46](https://github.com/Kayd-06/kube-copilot/pull/46)), StatefulSet and DaemonSet actions ([#47](https://github.com/Kayd-06/kube-copilot/pull/47)), multiple backend replicas ([#48](https://github.com/Kayd-06/kube-copilot/pull/48)) and dependency updates ([#50](https://github.com/Kayd-06/kube-copilot/pull/50)) |
| [v1.1.0](https://github.com/Kayd-06/kube-copilot/releases/tag/v1.1.0) | Fixes for anomaly model loading, Services RBAC and a dashboard warning ([#52](https://github.com/Kayd-06/kube-copilot/pull/52)); sign-in required to read proposals and the audit log ([#53](https://github.com/Kayd-06/kube-copilot/pull/53)); redesigned dashboard with 3D cluster topology ([#54](https://github.com/Kayd-06/kube-copilot/pull/54)) |

Possible future work, with no release dates set:

- Measure StatefulSet and DaemonSet actions end to end on a live cluster.
- Run the LLM evaluation ablations without retrieval and without lifecycle signals.
- Add automatic cleanup for the ConfigMaps created by shared action state.
- Add single sign-on (SSO/OIDC) for approvers.
- Publish a hosted demo environment.

## Limitations

- **Default anomaly model.** The committed model was trained on synthetic data and flags almost every pod in the real-cluster evaluation. Train on data from your own cluster before relying on its scores.
- **Small evaluations.** Cluster experiments ran on a single-node kind cluster over short periods. The LLM evaluations use one run per model on small sets of incidents, and the same person wrote the fixes, the test cases and the rubric.
- **Diagnosis errors.** Both evaluated models still mistake an external SIGKILL (exit 137) for an OOM kill. Diagnosis does not include init-container logs.
- **Public endpoints.** Most endpoints, including diagnosis, creating proposals and saving incidents, don't require authentication. Diagnoses send pod logs, events and other cluster context to the configured LLM provider. Restrict network access to the API and dashboard to trusted users.
- **Approver accounts.** Approvers are configured local accounts. There is no SSO and there are no roles, and individual sessions can't be revoked before they expire without removing the approver or changing the signing secret. Turning off approver authentication allows anyone who can reach the API to approve changes under any name.
- **Workload coverage.** Safe actions support Deployments, StatefulSets and DaemonSets only. Restart and rollback are blocked for StatefulSets and DaemonSets using `OnDelete` and for partitioned StatefulSets. StatefulSet and DaemonSet actions have only been tested with mocked Kubernetes clients and Helm rendering.
- **Verification.** A resolved action means the workload converged and stayed healthy for 20 seconds. It doesn't prove the application behaves correctly for users.
- **Storage and replicas.** The Helm chart uses temporary storage for Qdrant and, by default, for the SQLite audit log. Enable `qdrant.persistence` or `actions.audit.persistence.enabled` to keep that data. In shared mode, ConfigMaps accumulate and are never deleted automatically, and listing actions or audit events reads all of them. If the replica executing an action dies during execution or verification, that workload stays blocked until someone intervenes.
- **Network delay.** The `network_delay` chaos scenario was not evaluated because the test machine's kernel lacked `netem`. The LSTM autoencoder is experimental and is not served by the API.
- **Published images.** GHCR images are built for `linux/amd64` only.
- **Not implemented.** There are no approvals from chat tools such as Slack, and no tracing of LLM calls.

See [CONTRIBUTING.md](CONTRIBUTING.md) for development and [CHANGELOG.md](CHANGELOG.md) for the full change history.

## License

MIT © 2026 Kunal Dadlani
