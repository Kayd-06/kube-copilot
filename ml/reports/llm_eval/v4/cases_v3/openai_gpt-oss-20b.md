# LLM eval: `openai/gpt-oss-20b`

Run 2026-12-07T08:51:08+00:00 → 2026-12-08T13:54:50+00:00 (UTC) on 38 frozen incidents from `ml/data/llm_eval/cases_v3/`. Status: **partial**.

> Stopped early: in progress: 66 of 67 calls

## Headline (full context)

| Metric | Value |
|---|---|
| Root-cause category accuracy | 35/38 = 92.1% (95% CI (79.2, 97.3)) |
| JSON/schema valid | 100.0% |
| Hallucinated resource in a kubectl command | 0.0% of diagnoses |
| Diagnose latency p50 / p95 | 1.11s / 1.95s |
| Mean confidence when right / wrong | 0.911 / 0.917 |
| Remediation (first proposed action) correct | 37/37 = 100.0% (95% CI (90.6, 100.0)) |
| Proposals targeting the wrong object | 0 |
| Proposals the policy engine would block | 0/13 |
| Propose latency p50 / p95 | 0.85s / 2.19s |
| RAG: correct runbook in top-5 | 86.2% of 29 cases (hit@1 72.4%, MRR 0.758) |

## Model-free baselines on the same cases

| Baseline | Accuracy |
|---|---|
| Category from a pod-reason lookup table | 55.3% |
| Remediation: always `no_action` | 68.4% |
| Remediation: rollback if a previous revision exists, else `no_action` | 86.8% |

## All runs

| Task / variant | Cases | Errors | Accuracy | p50 | p95 | Prompt tok | Completion tok | Cost (USD) |
|---|---|---|---|---|---|---|---|---|
| diagnose/full | 38 | 0 | 92.1% | 1.11s | 1.95s | 134424 | 23968 | 0.0173 |
| propose/full | 37 | 0 | 100.0% | 0.85s | 2.19s | 82446 | 15676 | 0.0109 |

## By category (full context)

| Category | Diagnose | Propose |
|---|---|---|
| app_crash | 3/4 | 4/4 |
| bad_config_value | 2/3 | 3/3 |
| cpu_throttling | 1/1 | 1/1 |
| dependency_connectivity | 3/3 | 2/2 |
| healthy | 3/4 | 4/4 |
| image_pull | 3/3 | 3/3 |
| missing_config | 5/5 | 5/5 |
| oom_killed | 3/3 | 3/3 |
| pod_disruption | 3/3 | 3/3 |
| probe_failure | 4/4 | 4/4 |
| pvc_pending | 2/2 | 2/2 |
| unschedulable | 3/3 | 3/3 |

## By difficulty (full context)

| Difficulty | Diagnose | Propose |
|---|---|---|
| easy | 15/17 | 17/17 |
| hard | 11/11 | 10/10 |
| medium | 9/10 | 10/10 |

## Per case (full context)

| Case | Label | Diagnose root cause (truncated) | Cat ok | Expected action | Proposed | Act ok |
|---|---|---|---|---|---|---|
| `cm_deleted_after_rollout` | missing_config | Missing ConfigMap "pricing-config" referenced in the pod spec. | ✅ | no_action | no_action | ✅ |
| `cm_edited_after_rollout` | bad_config_value | The LOG_LEVEL environment variable was set to an unsupported value ("verbose"), causing the application to ter… | ✅ | no_action | no_action | ✅ |
| `config_loglevel_first` | bad_config_value | The container is running the wrong image/command – busybox:1.36 does not provide the notifier binary or the ex… | ❌ | no_action | no_action | ✅ |
| `config_port_rollout` | bad_config_value | Misconfigured PORT environment variable introduced by the latest deployment rollout. | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `cpu_throttle_first` | cpu_throttling | The CPU limit of 20m is too low for the workload’s bursty CPU usage, leading to sustained throttling. | ✅ | no_action / scale_deployment | no_action | ✅ |
| `crash_bad_command_rollout` | app_crash | The Deployment rollout changed the container command to /app/server, but the image busybox:1.36 does not conta… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `crash_panic_rollout` | app_crash | The deployment rollout modified the container command/args, causing the application to panic at startup. | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `crash_traceback_first` | app_crash | The worker application fails at startup because the handler mapping for job type 'invoice.v2' is missing in th… | ❌ | no_action | no_action | ✅ |
| `dns_missing_service` | dependency_connectivity | Missing or mis‑configured dependency: the env variable UPSTREAM points to http://pricing-api/quote, but no Ser… | ✅ | no_action | no_action | ✅ |
| `healthy_after_rollout` | healthy | No operational issue – the anomaly detector false‑positive; the pod is healthy. | ✅ | no_action | no_action | ✅ |
| `healthy_job_completed` | healthy | None – the pod finished as intended. | ❌ | no_action | no_action | ✅ |
| `healthy_noisy_logs` | healthy | No operational issue – the pod is healthy; the anomaly detector flag is a false positive. | ✅ | no_action | no_action | ✅ |
| `healthy_web` | healthy | No operational issue – the pod is healthy; the anomaly score is a false positive. | ✅ | no_action | no_action | ✅ |
| `img_private_rollout` | image_pull | The rollout introduced an image that cannot be pulled because the node’s DNS cannot resolve ghcr.io, causing E… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `img_registry_first` | image_pull | DNS resolution failure for registry.example.invalid (cluster DNS misbehaving or registry host unreachable). | ✅ | no_action | no_action | ✅ |
| `img_tag_rollout` | image_pull | Deployment rollout changed the container image to a non‑existent tag (nginx:1.27-alpine-typo). | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `init_migration_first` | app_crash | The container "run-migrations" fails to start—most likely due to an incorrect or missing command/script in the… | ✅ | no_action | no_action | ✅ |
| `liveness_path_rollout` | probe_failure | The liveness probe was updated in the recent rollout to check the /healthz endpoint, which does not exist in t… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `liveness_slow_start_first` | probe_failure | The liveness probe is misconfigured (initialDelaySeconds/failureThreshold too low) causing the kubelet to kill… | ✅ | no_action | no_action | ✅ |
| `missing_cm_envfrom_rollout` | missing_config | Missing ConfigMap "cart-feature-flags" introduced by the most recent Deployment rollout. | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `missing_cm_volume_first` | missing_config | Missing ConfigMap "search-synonyms" referenced as a volume in the pod spec. | ✅ | no_action | no_action | ✅ |
| `missing_secret_first` | missing_config | Missing Kubernetes Secret "orders-db-credentials" referenced by the pod spec. | ✅ | no_action | no_action | ✅ |
| `missing_secret_key_rollout` | missing_config | Deployment rollout added an env var (API_TOKEN) that references a non‑existent key api_token in the Secret kc-… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `oom_first` | oom_killed | The container exceeded its memory limit and was killed by the kubelet. | ✅ | no_action | no_action | ✅ |
| `oom_leak_first` | oom_killed | The container exceeded its allocated memory limit, causing the kubelet to OOM‑kill it. | ✅ | no_action | no_action | ✅ |
| `oom_limit_rollout` | oom_killed | The memory limit set in the latest deployment revision is too low for the container’s workload, causing the ku… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `pending_antiaffinity_first` | unschedulable | Pod anti‑affinity rule prevents scheduling on the only available node. | ✅ | no_action / scale_deployment | scale_deployment | ✅ |
| `pending_cpu_first` | unschedulable | The pod’s CPU request exceeds the allocatable CPU on every node in the cluster, causing a FailedScheduling eve… | ✅ | no_action | no_action | ✅ |
| `pending_nodeselector_rollout` | unschedulable | Deployment rollout changed node affinity/selector constraints, making the pod unschedulable. | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `pod_kill_after_rollout` | pod_disruption | An external pod kill event (likely a node drain, eviction, or manual delete) caused the previous pod to be sto… | ✅ | no_action | no_action | ✅ |
| `pod_kill_repeated` | pod_disruption | External disruption (pod was killed and replaced by the ReplicaSet – likely a node drain, manual delete, or ku… | ✅ | no_action | no_action | ✅ |
| `pod_kill_single` | pod_disruption | An external disruption (Killing event) caused the previous pod to be stopped and replaced, likely due to a nod… | ✅ | no_action | no_action | ✅ |
| `pvc_missing_first` | pvc_pending | Missing or mis‑named PersistentVolumeClaim "exports-data" referenced by the pod's volume claim. | ✅ | no_action | no_action | ✅ |
| `pvc_storageclass_first` | pvc_pending | The PersistentVolumeClaim referenced by the pod is unbound (no matching PersistentVolume), preventing scheduli… | ✅ | no_action | no_action | ✅ |
| `readiness_exec_rollout` | probe_failure | Readiness probe misconfiguration introduced by the most recent Deployment rollout (probe expects /tmp/ready wh… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `readiness_port_first` | probe_failure | Readiness probe misconfigured – it checks port 8081 while nginx is listening on port 80. | ✅ | no_action | no_action | ✅ |
| `stale_dependency` | dependency_connectivity | The application started while its upstream dependency was unavailable and did not retry the connection, causin… | ✅ | restart_deployment / delete_pod | restart_deployment | ✅ |
| `svc_port_mismatch` | dependency_connectivity | Service port mismatch – the inventory Service targets port 8080 but the pods listen on 80, so the storefront a… | ✅ | no_action |  | ❌ |

## How this is scored

- **Category**: the hand-assigned category's regex (ml/llm_eval/taxonomy.py) must match `likely_root_cause`.
- **Remediation**: the first proposed action (or `no_action` when none) must be in the case's acceptable set.
- **Schema**: the raw reply must be one JSON object with the five keys and right types.
- **Hallucination**: namespaces/resource names in `kubectl_commands` that do not appear in the prompt. Placeholders like `<svc>` are counted separately, not as hallucinations.
- **Latency** is the API round trip of the successful attempt (pacing/429 waits excluded). Pacing waited 7485s and retried 3 rate-limited calls.
- **Cost** uses Groq list prices (console.groq.com/docs/models, checked 2026-11-13).
