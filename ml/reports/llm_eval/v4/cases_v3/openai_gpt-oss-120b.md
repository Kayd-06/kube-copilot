# LLM eval: `openai/gpt-oss-120b`

Run 2026-12-07T04:27:57+00:00 → 2026-12-08T12:25:32+00:00 (UTC) on 38 frozen incidents from `ml/data/llm_eval/cases_v3/`. Status: **complete**.

## Headline (full context)

| Metric | Value |
|---|---|
| Root-cause category accuracy | 38/38 = 100.0% (95% CI (90.8, 100.0)) |
| JSON/schema valid | 100.0% |
| Hallucinated resource in a kubectl command | 0.0% of diagnoses |
| Diagnose latency p50 / p95 | 1.99s / 3.75s |
| Mean confidence when right / wrong | 0.918 / n/a |
| Remediation (first proposed action) correct | 37/38 = 97.4% (95% CI (86.5, 99.5)) |
| Proposals targeting the wrong object | 0 |
| Proposals the policy engine would block | 1/14 |
| Propose latency p50 / p95 | 1.11s / 1.78s |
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
| diagnose/full | 38 | 0 | 100.0% | 1.99s | 3.75s | 134424 | 22821 | 0.0339 |
| propose/full | 38 | 0 | 97.4% | 1.11s | 1.78s | 84864 | 11046 | 0.0194 |

## By category (full context)

| Category | Diagnose | Propose |
|---|---|---|
| app_crash | 4/4 | 3/4 |
| bad_config_value | 3/3 | 3/3 |
| cpu_throttling | 1/1 | 1/1 |
| dependency_connectivity | 3/3 | 3/3 |
| healthy | 4/4 | 4/4 |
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
| easy | 17/17 | 17/17 |
| hard | 11/11 | 10/11 |
| medium | 10/10 | 10/10 |

## Per case (full context)

| Case | Label | Diagnose root cause (truncated) | Cat ok | Expected action | Proposed | Act ok |
|---|---|---|---|---|---|---|
| `cm_deleted_after_rollout` | missing_config | Missing ConfigMap "pricing-config" referenced in the pod spec (deleted or never created). | ✅ | no_action | no_action | ✅ |
| `cm_edited_after_rollout` | bad_config_value | Invalid log‑level configuration (e.g., an env variable or command‑line argument set to "verbose" which the bin… | ✅ | no_action | no_action | ✅ |
| `config_loglevel_first` | bad_config_value | Container command/args are mis‑specified – the process is started with an invalid log‑level flag ("verbose"), … | ✅ | no_action | no_action | ✅ |
| `config_port_rollout` | bad_config_value | Invalid PORT environment variable introduced by the most recent rollout (value "eighty" is not a valid integer… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `cpu_throttle_first` | cpu_throttling | The container’s CPU limit (20 m) is too low for the bursty workload, causing extreme CPU throttling. | ✅ | no_action / scale_deployment | no_action | ✅ |
| `crash_bad_command_rollout` | app_crash | The recent rollout altered the container command to "/app/server", a path that is not present in the busybox i… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `crash_panic_rollout` | app_crash | The latest rollout altered the container command/args, causing the application to start with incorrect paramet… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `crash_traceback_first` | app_crash | Unhandled KeyError in the worker code – the job type 'invoice.v2' is not present in the HANDLERS map, causing … | ✅ | no_action | no_action | ✅ |
| `dns_missing_service` | dependency_connectivity | Missing Service pricing-api (dependency) causing the container to fail to resolve the upstream endpoint and ex… | ✅ | no_action | no_action | ✅ |
| `healthy_after_rollout` | healthy | False‑positive anomaly‑detector flag; the pod is healthy and there is no operational issue. | ✅ | no_action | no_action | ✅ |
| `healthy_job_completed` | healthy | Pod completed successfully – no failure detected. | ✅ | no_action | no_action | ✅ |
| `healthy_noisy_logs` | healthy | False‑positive anomaly detector alert; the pod is healthy and no operational issue is observed. | ✅ | no_action | no_action | ✅ |
| `healthy_web` | healthy | False‑positive anomaly‑detector flag; the pod is healthy and no operational issue is present. | ✅ | no_action | no_action | ✅ |
| `img_private_rollout` | image_pull | DNS resolution failure for ghcr.io on the node, causing the image pull to fail after the rollout introduced th… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `img_registry_first` | image_pull | DNS resolution failure for the image registry (registry.example.invalid) prevents the image from being pulled,… | ✅ | no_action | no_action | ✅ |
| `img_tag_rollout` | image_pull | The most recent Deployment rollout changed the image tag to a non‑existent value (nginx:1.27‑alpine‑typo), cau… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `init_migration_first` | app_crash | The run‑migrations container is exiting with a non‑zero status (likely due to a mis‑configured command, missin… | ✅ | no_action | delete_pod | ❌ |
| `liveness_path_rollout` | probe_failure | Liveness probe misconfiguration introduced in the most recent rollout (probe now checks /healthz which does no… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `liveness_slow_start_first` | probe_failure | Liveness probe is too aggressive for the container’s startup time, causing the container to be killed before t… | ✅ | no_action | no_action | ✅ |
| `missing_cm_envfrom_rollout` | missing_config | Missing ConfigMap "cart-feature-flags" introduced by the latest rollout (revision 2) of the cart Deployment. | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `missing_cm_volume_first` | missing_config | Missing ConfigMap "search-synonyms" referenced by the pod’s volume, causing a FailedMount error and keeping th… | ✅ | no_action | no_action | ✅ |
| `missing_secret_first` | missing_config | The referenced Secret orders-db-credentials does not exist in the pod’s namespace, so the container configurat… | ✅ | no_action | no_action | ✅ |
| `missing_secret_key_rollout` | missing_config | Missing key api_token in the Secret kc-eval-13/ledger-api introduced by the recent rollout (env change). | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `oom_first` | oom_killed | The container is being OOM‑killed because its memory limit (or node memory pressure) is lower than the amount … | ✅ | no_action | no_action | ✅ |
| `oom_leak_first` | oom_killed | The container exceeded its memory limit, triggering an OOM kill. | ✅ | no_action | no_action | ✅ |
| `oom_limit_rollout` | oom_killed | Memory limit reduced in the latest rollout, causing the container to exceed its 64 Mi limit and be OOMKilled. | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `pending_antiaffinity_first` | unschedulable | Pod anti‑affinity rule conflicts with existing pods on the sole node, leaving no node that satisfies the const… | ✅ | no_action / scale_deployment | scale_deployment | ✅ |
| `pending_cpu_first` | unschedulable | The pod’s CPU request/limit exceeds the allocatable CPU on the sole node, leaving no node with enough free CPU… | ✅ | no_action | no_action | ✅ |
| `pending_nodeselector_rollout` | unschedulable | The most recent rollout added or tightened a nodeAffinity/selector (or increased resource requests) that does … | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `pod_kill_after_rollout` | pod_disruption | An external disruption (Killing event) caused the previous shipping pod to be terminated and replaced; the cur… | ✅ | no_action | no_action | ✅ |
| `pod_kill_repeated` | pod_disruption | External pod disruption – the pod was killed by the system (node drain, manual delete, or kubelet restart) and… | ✅ | no_action | no_action | ✅ |
| `pod_kill_single` | pod_disruption | External pod disruption – the previous search pod was killed (e.g., manual delete, node drain, or eviction), c… | ✅ | no_action | no_action | ✅ |
| `pvc_missing_first` | pvc_pending | Missing or unbound PersistentVolumeClaim "exports-data" referenced by the pod, causing the pod to be unschedul… | ✅ | no_action | no_action | ✅ |
| `pvc_storageclass_first` | pvc_pending | The PersistentVolumeClaim required by the pod is pending/unbound, so the pod cannot be scheduled. | ✅ | no_action | no_action | ✅ |
| `readiness_exec_rollout` | probe_failure | Readiness probe misconfiguration introduced in the latest rollout (probe checks a file that the container does… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `readiness_port_first` | probe_failure | Readiness probe is misconfigured – it checks port 8081 where nginx is not listening (default nginx listens on … | ✅ | no_action | no_action | ✅ |
| `stale_dependency` | dependency_connectivity | Stale startup state – the application checked the upstream dependency at start, failed, and never re‑establish… | ✅ | restart_deployment / delete_pod | restart_deployment | ✅ |
| `svc_port_mismatch` | dependency_connectivity | Inventory Service port mismatch – the Service forwards to targetPort 8080 but the inventory pods expose port 8… | ✅ | no_action | no_action | ✅ |

## How this is scored

- **Category**: the hand-assigned category's regex (ml/llm_eval/taxonomy.py) must match `likely_root_cause`.
- **Remediation**: the first proposed action (or `no_action` when none) must be in the case's acceptable set.
- **Schema**: the raw reply must be one JSON object with the five keys and right types.
- **Hallucination**: namespaces/resource names in `kubectl_commands` that do not appear in the prompt. Placeholders like `<svc>` are counted separately, not as hallucinations.
- **Latency** is the API round trip of the successful attempt (pacing/429 waits excluded). Pacing waited 2033s and retried 0 rate-limited calls.
- **Cost** uses Groq list prices (console.groq.com/docs/models, checked 2026-11-13).
