# Changelog

All notable changes to Kube Copilot are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project aims to follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.1.0] — 2026-12-22

### Added

- **Redesigned Incident Workbench dashboard (#54).** The dashboard is now a full-width SRE workbench with a sticky navigation rail and command bar, an interactive 3D cluster topology map (drag to orbit, camera presets, zoom, hover tooltips, click a pod to diagnose), a KPI strip (unhealthy pods, flagged anomalies, disruptions, affected namespaces), tabbed Unhealthy pods / Anomalies / Disruptions views with namespace filter pills, and a sticky Diagnosis & Remediation inspector. The audit log view gains summary metrics, status filter pills and search, and the approver sign-in and dry-run diffs are restyled. Adds the `lucide-react` dependency.

### Changed

- **Sign-in to read proposals and the audit log (#53).** While approver authentication is on (the default), `GET /actions`, `GET /actions/{id}` and `GET /audit` need `Authorization: Bearer <token>` from a signed-in approver, checked the same way as approve/reject: 401 without a valid token, 503 when no approvers are configured. With `ACTIONS_APPROVER_AUTH_REQUIRED=false` reads stay open as before. Shared (multi-replica) mode behaves the same. `/actions/config`, health, diagnosis, anomaly and disruption endpoints stay public; they return no action or audit data. The dashboard's audit log page asks for sign-in with the existing sign-in form and sends the token, and proposal cards fetch details and timelines with the token. **Breaking for API clients** that read these endpoints without a token.

### Fixed

- **Anomaly model failed to load with scikit-learn 1.10 (#52).** The dependency cleanup (#50) raised the minimum to `scikit-learn>=1.9.1`, and fresh installs got 1.10.0, which cannot unpickle the Isolation Forest committed at `backend/models/isolation_forest.joblib` (saved with 1.9.1). `/anomalies` and `/pods/{ns}/{name}/anomaly` returned 503 and Diagnose ran without an anomaly score, including in the published backend image. scikit-learn is now pinned to `>=1.9.1,<1.10`, and a test loads the committed model.
- **Dependency check never ran in Helm installs (#52).** The chart's read-only ClusterRole did not allow `get` on `services`, so `read_namespaced_service` was refused with 403 and the dependency check silently returned nothing. The ClusterRole now grants `get` on `services`.
- **Dashboard showed "Knowledge store was unavailable" when only the anomaly score was missing (#52).** The diagnosis stream sends a `warning` event both for an unavailable knowledge store and for an unavailable anomaly score, and the UI treated every warning as a knowledge-store failure. It now checks the warning text.

## [1.0.0] — 2026-12-22

### Changed

- **Dependency updates.** Applied the updates from the open Dependabot PRs in #50: GitHub Actions (docker/* actions, azure/setup-helm v5), base images (python 3.13-slim, node 26-alpine), Next 16 and TypeScript 7 in the frontend, higher minimum versions for the Python packages, and Terraform AWS provider 6 and Helm provider 3 (the Helm provider config was migrated to the v3 syntax).

### Added

- **Multiple backend replicas with safe actions.** New shared mode (`ACTIONS_STORE_BACKEND=kubernetes`, Helm `actions.sharedState.enabled=true`): action records and audit events are ConfigMaps, the approve/reject decision lock is a coordination.k8s.io Lease, and failed sign-in counts are a ConfigMap, all in the release namespace and written with optimistic concurrency. Approver sessions need a shared `ACTIONS_AUTH_SECRET` in this mode (the chart generates and keeps one if none is configured); without it sign-in and approvals fail closed. The chart allows `backend.replicaCount > 1` with actions enabled only in shared mode, and adds a Role limited to `get/list/create/update` on ConfigMaps and Leases in the release namespace. The default (`sqlite`, one replica) is unchanged.

### Added

- **Safe actions for StatefulSets and DaemonSets.** New actions `rollback_statefulset`, `restart_statefulset`, `scale_statefulset` (bounded like Deployments), `rollback_daemonset` and `restart_daemonset`; DaemonSets cannot be scaled. Rollbacks restore the pod template of the previous ControllerRevision. `delete_pod` now also accepts crashlooping pods owned by a StatefulSet or DaemonSet. The LLM is offered only the tools for the incident pod's workload kind, and policy blocks an action aimed at another kind, another workload, a denied namespace, a workload using `updateStrategy: OnDelete` (restart/rollback) or a partitioned StatefulSet. Dry run, authenticated approval, verification, audit log, cooldowns and revert work as for Deployments. Action records gain `workload_kind`. The Helm actions Role adds `get/patch statefulsets,daemonsets`, `get/patch statefulsets/scale` and `get/list controllerrevisions`, only when `actions.enabled=true`.

### Added

- **Approver authentication for safe actions**, on by default (`ACTIONS_APPROVER_AUTH_REQUIRED=true`). Approvers are configured accounts (`ACTIONS_APPROVERS` or `ACTIONS_APPROVERS_FILE`) with PBKDF2-SHA256 password hashes and/or hashed API tokens; `POST /auth/login` returns an HMAC-SHA256 signed bearer token and `GET /auth/me` returns the signed-in approver. Approve and reject return 401 without a valid token, and 503 when no approvers are configured. The audit log records `approver:<username>` with `authenticated: true` instead of a self-declared name. Failed sign-ins are throttled per username. `python -m app.actions.auth_cli` creates password hashes, API tokens and signing secrets. The dashboard asks approvers to sign in instead of typing a name. Helm: `actions.approverAuth.*`. Setting `ACTIONS_APPROVER_AUTH_REQUIRED=false` restores the old self-declared name and is documented as insecure.

### Fixed (from the LLM eval, v4 fixes)

- **Rollout evidence** (`app/rollout.py`), sent to both Diagnose and the proposer. From the Deployment's ReplicaSet revisions and the pod-template diff it says `NO ROLLOUT` (revision 1), `LINKED`/`ROLLOUT-CAUSED` (a failure signal points at a field the latest rollout changed: an image it can't pull, a Secret/ConfigMap/volume/key it started referencing, a probe it added, a limit it lowered, a command or env value it changed, an init container it added), or `NOT LINKED`. Diagnose now receives the owning Deployment; before, it had no rollout information at all.
- **Scoped dependency rule.** "Dependency down, don't act" now applies only to in-cluster Services in the dependency check that are down or missing, and only when the failure isn't linked to the rollout. A Secret, ConfigMap, volume, image or registry is not a dependency. This addresses the PR #34 regressions (`ho_secret_volume_rollout`, `ho_img_quay_rollout`, `ho_pod_kill_two`).

### Added (eval, v4 fixes)

- **Held-out v4**: 12 fresh incidents captured live on kind with Chaos Mesh (7 rollout-caused, 5 rollback traps), with the labels and rubric committed before capture and before any model run (`cases_heldout_v4.py`, `rubric_heldout_v4.md`). `capture.py --set heldout_v4` and a Chaos Mesh `container_kill` hook.
- Harness: `--by-case`, `--first`, and the report is written after every call so an interrupted run can `--resume`. `make eval-compare-v4`.
- Results (`ml/reports/llm_eval/v4/README.md`), hand-checked, held-out v4, PR #34 code → this PR:
  - **gpt-oss-120b:** root cause 11/12 → 11/12, remediation 10/12 → 12/12, rollbacks needed 5/7 → 7/7.
  - **gpt-oss-20b:** root cause 10/12 → 10/12, remediation 10/12 → 11/12, rollbacks needed 5/7 → 7/7.
  - Rollback avoided on 5/5 traps by both models and both code versions. The "roll back whenever a previous revision exists" baseline scores 8/12.
  - New issues: 20b now blames the rollout for a Secret edited afterwards (Diagnose only; the proposer still declined) and restarts a pod that recovered from a container kill.
- Held-out v3 re-run is complete. All three PR #34 regressions are fixed (`ho_secret_volume_rollout` 120b and `ho_img_quay_rollout` 20b now roll back; `ho_pod_kill_two` 120b no longer blames a rollout). Root cause, hand-checked, PR #34 → this PR: 120b 16/17 → 17/17, 20b 17/17 → 16/17 (new miss: `ho_trap_node_cordoned`, borderline). Remediation 16/17 → 17/17 for both. The original-38 re-run is complete for 120b (root cause 38/38; remediation 37/38) and complete for 20b (root cause 36/38, with two new Diagnose misses; remediation 38/38). Three 120b calls first errored and were retried with `--resume`; see the v4 report.

### Fixed (from the LLM eval, PR #34)

- **Dependency check** (`app/dependencies.py`). For the in-cluster Services named in a pod's env, it reports whether each one exists, its Ready backing pods and when they became Ready, and whether the Service `targetPort` matches a port the pods declare. The result is added to Diagnose and the proposer as a verdict: missing, down now, port mismatch, or recovered after this pod started. It is also returned as `DiagnoseResponse.dependencies`. A new `stale-dependency.md` runbook covers the recovered case.
- **Health summary** in the Diagnose prompt, computed from Kubernetes state (Ready, restarts, warning events, throttling, disruption, dependencies) and not from logs. The new rules say that log noise on a healthy pod is not an outage and that a failing readiness probe is often a symptom.
- **The proposer sees resource regressions.** It now gets Prometheus usage and throttling, and resource diffs are annotated (for example `LOWERED cpu limit to 6% of the previous value`). A rollout that cut a limit and left the pod throttled is rolled back even when the pod is Ready.

### Added (eval, PR #34)

- 5 held-out **rollback traps** (`build_traps`), with a rubric committed before any run, plus `cases_v3/` and `heldout_v3/` (schema 3, with the dependency field and retrieval re-run). `traps_before/` runs the PR #33 code on the traps. `compare.py` can merge reports and scores the traps.
- Results (`ml/reports/llm_eval/v3/README.md`), hand-checked, on held-out 17 (12 + 5 traps), PR #33 → PR #34:
  - **gpt-oss-120b:** root cause 16/17 → 16/17, remediation 16/17 → 16/17.
  - **gpt-oss-20b:** root cause 15/17 → 17/17, remediation 15/17 → 16/17.
  - `ho_cpu_limit_rollout` is now rolled back by both models.
  - Rollback was avoided on 5/5 traps by both code versions.
  - New regressions: `ho_secret_volume_rollout` and `ho_pod_kill_two` (120b), and `ho_img_quay_rollout` (20b).
- The original-38 re-run is **partial** (daily quota). 120b covered 30/76 calls and 20b covered 25/76, all of them Diagnose. On those cases there are no regressions. `stale_dependency` was not reached.

### Fixed (from the LLM eval)

- **Safe actions see the whole rollout.** `DeploymentState` carries `template_diff`, a field-level diff of the full pod template between the previous and current ReplicaSet revisions (env, envFrom, ConfigMap/Secret refs, probes, resources, nodeSelector/affinity, volumes; API-server defaults dropped), and `template_refs`. The proposer prompt rolls back when the failure matches a change and refuses when the only change is unrelated.
- **Diagnose evidence.** Lifecycle signals have their own structured section with counts and an explicit disruption flag. Container requests/limits are in the prompt. `PrometheusClient.pod_usage` adds CPU use, the CFS-throttled share and memory vs limits (`DiagnoseResponse.usage`). The anomaly score is presented as weak, uncalibrated evidence that needs corroboration. A new `cpu-throttling.md` runbook, and the retrieval query mentions throttling when it is measured.
- **Prompt size.** `app/logcompact.py` collapses repeated lines and keeps error lines (with traceback context), the head and the tail within a budget (3,000 chars per log for Diagnose, 1,500 for the proposer). The probe-loop case that hit HTTP 413 now fits.
- **gpt-oss-20b "Tool choice is required".** The proposer retries once with `tool_choice=auto`.

### Added (eval)

- `ml/data/llm_eval/cases_v2/` (schema 2): v1 with 16 cases re-captured for the new fields, with the same scenarios and labels. `cases/` (v1) is kept unchanged.
- `ml/data/llm_eval/heldout/`: 12 held-out incidents (`ml/llm_eval/cases_heldout.py`), labels committed before capture, captured after the prompts were frozen. `make eval-heldout`, `make eval-capture-heldout`, and `make eval-compare` (`ml/llm_eval/compare.py`).
- The runner waits for Groq's daily quota with `--wait-daily HOURS`; reports default to `ml/reports/llm_eval/v2/`.
- Results (`ml/reports/llm_eval/v2/README.md`), all hand-checked. **Held-out** (old code from PR #31 vs new code, same 12 incidents): root cause 10/12 to 12/12 and remediation 7/12 to 11/12 for both gpt-oss-120b and gpt-oss-20b, with rollouts 2/7 to 6/7. A trivial "roll back if a previous revision exists" rule also scores 12/12 there, because the held-out set has no rollback traps. **Original 38** (prompts tuned on these): root cause 30/38 to 36/38 (120b) and 31/38 to 37/38 (20b). Remediation 30/38 to 37/38 and 29/38 to 38/38. All 7 previously refused rollbacks are now correct, and the 4 traps where rollback would not help still get none. 20b's healthy-pod "regressions" by regex are matcher misses. `stale_dependency` is a real 20b regression.
- `ml/reports/llm_eval/heldout_before/` (old code on the held-out set), `hand_checks_v2.json`, `hand_checks_heldout_before.json`, and gpt-oss-20b held-out hand checks.

### Added (LLM eval harness, PR #31)

- **LLM evaluation harness** (`ml/llm_eval`, `make eval`). 38 incidents reproduced on kind with hand labels written from the injected fault: category, acceptable safe-actions tool, matching runbooks and difficulty. 11 are hard. They are frozen as JSON fixtures (`ml/data/llm_eval/cases`) holding exactly what Diagnose and the proposer receive. The harness reports deterministic root-cause and remediation scoring, a JSON schema check, RAG hit@k/MRR, a kubectl hallucination check, p50/p95 latency, tokens and cost, model-free baselines, Wilson intervals, `--variants no_rag,no_signals` ablations, rate-limit pacing with `--resume`, and `--rescore`. An optional LLM judge (`make eval-judge`) has a fixed rubric and is compared against hand checks (`ml/data/llm_eval/hand_checks.json`). `make eval-capture` re-creates the incidents in throwaway `kc-eval-NN` namespaces.
- First results (`ml/reports/llm_eval/README.md`). On `openai/gpt-oss-120b`: root cause 30/38 hand-checked (27/38 by regex), remediation 30/38, schema 97.4%, no hallucinated resources, Diagnose p50 1.8 s. On `openai/gpt-oss-20b`: 31/38 hand-checked (27/38 by regex), remediation 29/38. The regex matcher agreed with the hand check on 34/37 and 33/37 diagnoses, the judge (`qwen/qwen3.8-27b`) on 33/37 and 35/37.
- Offline CI tests for the fixtures and scorers (`backend/tests/test_llm_eval.py`), and a manual `LLM eval` workflow that uses a `GROQ_API_KEY` secret.
- `LLMExplainer.explain_detailed()` returns the raw text, parse status and token usage. `ProposalResult` carries token usage.

### Known issues found by the eval (addressed above; kept for history)

- The safe-actions proposer only sees image and command for the current and previous revision, so rollouts that break env, probes, resources or nodeSelector look identical and are not rolled back (7 of 11 rollout cases).
- Diagnose ignores pod-kill lifecycle signals (0/3), is misled by false-positive metric anomalies on healthy pods, and has no log-size cap: one prompt exceeded Groq's free-tier 8K TPM.

### Added (earlier in this cycle)

- **Safe actions (human-in-the-loop remediation)**, off by default (`ACTIONS_ENABLED=false`). `POST /pods/{ns}/{pod}/actions/propose` asks the LLM via function calling for one of four actions: `rollback_deployment`, `restart_deployment`, `scale_deployment` (bounded) or `delete_pod` (crashlooping, Deployment-owned only), or `no_action`. Policy in code (`backend/app/actions/policy.py`): tool allowlist, exact parameters, namespace allow/deny list with `kube-system` always refused, incident scope, scale bounds, live target checks. Every proposal is dry-run on the API server (`dryRun=All`) and shown as a diff. Approve/reject endpoints record the approver; approval re-checks policy on fresh state and enforces a global kill switch, proposal TTL, one action in flight per workload, a per-workload cooldown and an hourly cap. After execution the backend verifies recovery (replicas, bad pods, restarts, lifecycle signals) and records time to recovery; scale and rollback can be reverted through a new proposal.
- SQLite audit log of every proposal, block, decision, execution and verification: `GET /audit`, `GET /actions`, `GET /actions/{id}`.
- Dashboard: a Safe actions panel on the diagnosis view (proposal cards with dry-run diff, Approve/Reject, verification status, timeline, revert) and an `/audit` page.
- Helm `actions.*` values. With `actions.enabled=true` the chart adds one namespaced Role per `actions.namespaces` entry (patch deployments, get/patch deployments/scale, delete pods), mounts `/data` for the audit log (emptyDir or PVC), and refuses to render with denied namespaces, no namespaces, or more than one backend replica. CI renders both cases.
- `scripts/e2e_safe_actions.py`, `make actions-demo-up`, `make backend-dev-actions`, `make actions-e2e`, and the kind results in `docs/reports/safe_actions_e2e.md`: 9/9 approved rollbacks resolved across three faulty-rollout scenarios (full-outage case healthy 3.3 to 11.7 s after approval); the model declined (`no_action`) on a stale-config crashloop 3/3 times.
- `docs/SAFE_ACTIONS.md` with the flow, guardrails and limits.

- Pod-disruption detector from Kubernetes events and lifecycle state (`ml/lifecycle.py`). It flags pod replacements and disappearances that no scale-up or rollout explains, available < desired replicas, container restarts, and disruption events (`Killing`, `BackOff`, `OOMKilling`, `Evicted`, `NodeNotReady`, ...) on pods and ReplicaSets. Events about Chaos Mesh objects are ignored.
- `/anomalies` merges it with the Isolation Forest: `is_anomaly` is now the union, with new `metric_anomaly`, `detectors`, `lifecycle_signals`, workload `disruptions` and `lifecycle_unavailable` fields. The new `GET /disruptions` endpoint reads the Kubernetes API only. Diagnose passes lifecycle signals to the LLM prompt. The dashboard shows workload disruptions and per-pod signals.
- `make collect` now records Kubernetes events (`events.jsonl.gz`) and kube-state-metrics lifecycle series (`lifecycle.csv.gz`) during a run.
- Held-out run `ml/data/real/run-box-03` (63 min, 3 pod-kill windows plus CPU, memory, leak and restart faults), and `make eval-lifecycle` with its report at `ml/reports/lifecycle_metrics.md`. On app pods, pod-kill recall went from 0.037 (forest) to 0.851, and union P/R/F1 is 0.570 / 0.824 / 0.674, against 0.555 / 0.330 / 0.413 for the forest alone.

### Changed

- Default Groq model is now `openai/gpt-oss-120b` (`LLM_MODEL`, Helm `llm.model`, Terraform `llm_model`). The previous default, `llama-3.3-70b-versatile`, is no longer listed for typical Groq keys. Override with `LLM_MODEL` as before.
- The Helm ClusterRole can also get/list/watch `deployments` and `replicasets`. Without that permission, lifecycle signals still work from events and pods.
- `ml.train_real.evaluate_predictions` scores predictions from any detector with the same report format.

## [0.4.0] — 2026-11-12

Phase 4 — DevOps polish.

### Added

- Helm chart at `deploy/helm/kube-copilot` with backend and frontend Deployments, optional Ingress, ConfigMap/Secret (LLM key via `llm.existingSecret`), a least-privilege ClusterRole (get/list/watch pods, logs, and events), optional in-chart Qdrant, probes, and resource limits. `values-kind.yaml` is sized for a single-node kind cluster.
- `make helm-install` / `make helm-uninstall` / `make images` / `make kind-load`. The backend runs with in-cluster config, which is the supported way past kind advertising the API server as `127.0.0.1`.
- GitHub Actions CI: ruff + pytest, frontend lint/build, Helm lint, optional hadolint, Terraform fmt/validate, and a kind e2e job that installs the chart and smoke-tests `/health`.
- Image workflow that builds and pushes to GHCR on `main` and version tags, then scans with Trivy.
- Dependabot for pip, npm, GitHub Actions, Docker, and Terraform.
- Terraform module at `deploy/terraform` that provisions a small AWS EC2 VM, installs k3s, and deploys the chart with `helm_release`. Not applied in CI.
- Grafana dashboard (pod CPU, memory, restarts, anomaly scores, diagnose latency, LLM calls) provisioned by `make grafana-up`.
- Backend `/metrics` via prometheus-fastapi-instrumentator, plus custom metrics for anomaly scores, diagnose latency, and LLM calls.
- The Next.js app proxies same-origin `/api` to `BACKEND_URL`, so the dashboard works when only the frontend Service is exposed.
- `CONTRIBUTING.md`, issue and pull request templates, `docs/DEMO.md`, and `docs/RESUME.md`.

### Changed

- Backend version is now `0.4.0`.
- README architecture diagram and layout cover the Helm / CI / Grafana / Terraform packaging.
- Docker Compose frontend talks to the backend through `/api` instead of a baked-in `localhost:8000` URL.

## [0.3.0] — 2026-11-12

Phase 3 — ML anomaly detection.

- Isolation Forest trained on synthetic pod metrics, tracked with MLflow, served from the API.
- Lightweight Prometheus + kube-state-metrics + metrics-server stack for kind.
- Anomalies panel on the dashboard and a leaking `leak-app` demo pod.
- Evaluation numbers are reported on a held-out synthetic test set only.

## [0.2.0] — 2026-11-12

Phase 2 — RAG with Qdrant.

- 12 runbooks, FastEmbed on CPU, Qdrant (Docker, on-disk, or in-memory).
- Diagnose cites retrieved chunks and can persist resolved incidents.
- Streaming answers on the dashboard.

## [0.1.0] — 2026-11-12

Phase 1 — working core.

- FastAPI backend that lists unhealthy pods and asks an LLM (Groq by default) to explain them.
- Next.js dashboard, kind demo cluster, and intentionally broken workloads.

[Unreleased]: https://github.com/Kayd-06/kube-copilot/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/Kayd-06/kube-copilot/compare/v1.0.0...v1.1.0
