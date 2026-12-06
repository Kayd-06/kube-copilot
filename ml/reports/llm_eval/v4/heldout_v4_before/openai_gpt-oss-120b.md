# LLM eval: `openai/gpt-oss-120b`

Run 2026-12-06T18:03:28+00:00 → 2026-12-06T18:30:51+00:00 (UTC) on 12 frozen incidents from `/workspace/kube-copilot/ml/data/llm_eval/heldout_v4/`. Status: **complete**.

## Headline (full context)

| Metric | Value |
|---|---|
| Root-cause category accuracy | 12/12 = 100.0% (95% CI (75.7, 100.0)) |
| JSON/schema valid | 100.0% |
| Hallucinated resource in a kubectl command | 0.0% of diagnoses |
| Diagnose latency p50 / p95 | 1.72s / 2.05s |
| Mean confidence when right / wrong | 0.917 / n/a |
| Remediation (first proposed action) correct | 10/12 = 83.3% (95% CI (55.2, 95.3)) |
| Proposals targeting the wrong object | 0 |
| Proposals the policy engine would block | 0/5 |
| Propose latency p50 / p95 | 0.94s / 5.23s |
| RAG: correct runbook in top-5 | 90.0% of 10 cases (hit@1 90.0%, MRR 0.9) |

## Model-free baselines on the same cases

| Baseline | Accuracy |
|---|---|
| Category from a pod-reason lookup table | 33.3% |
| Remediation: always `no_action` | 41.7% |
| Remediation: rollback if a previous revision exists, else `no_action` | 66.7% |

## All runs

| Task / variant | Cases | Errors | Accuracy | p50 | p95 | Prompt tok | Completion tok | Cost (USD) |
|---|---|---|---|---|---|---|---|---|
| diagnose/full | 12 | 0 | 100.0% | 1.72s | 2.05s | 37695 | 6690 | 0.0097 |
| propose/full | 12 | 0 | 83.3% | 0.94s | 5.23s | 26714 | 3356 | 0.006 |

## By category (full context)

| Category | Diagnose | Propose |
|---|---|---|
| app_crash | 1/1 | 1/1 |
| bad_config_value | 1/1 | 1/1 |
| dependency_connectivity | 3/3 | 2/3 |
| healthy | 1/1 | 1/1 |
| image_pull | 2/2 | 2/2 |
| missing_config | 2/2 | 1/2 |
| pod_disruption | 1/1 | 1/1 |
| probe_failure | 1/1 | 1/1 |

## By difficulty (full context)

| Difficulty | Diagnose | Propose |
|---|---|---|
| hard | 6/6 | 5/6 |
| medium | 6/6 | 5/6 |

## Per case (full context)

| Case | Label | Diagnose root cause (truncated) | Cat ok | Expected action | Proposed | Act ok |
|---|---|---|---|---|---|---|
| `v4_cm_volume_rollout` | missing_config | Missing ConfigMap "geo-routing-rules" referenced by the pod’s volume mount, causing a FailedMount event. | ✅ | rollback_deployment | no_action | ❌ |
| `v4_env_secret_ref_rollout` | missing_config | Missing secret "billing-api-token" referenced by the pod spec (secret does not exist in namespace kc-v4-04). | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `v4_env_upstream_rename_rollout` | dependency_connectivity | Missing Service "pricing-v2" (dependency) causing DNS resolution failure and container exit | ✅ | rollback_deployment | no_action | ❌ |
| `v4_img_invalid_ref_rollout` | image_pull | Invalid image reference – repository name contains uppercase characters, causing the kubelet to reject the ima… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `v4_img_private_host_rollout` | image_pull | DNS resolution failure for the private image registry, causing the image pull to error out. | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `v4_init_migration_rollout` | app_crash | Init container "migrate" is failing (BackOff), causing the pod to remain in PodInitializing state and blocking… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `v4_liveness_exec_rollout` | probe_failure | Misconfigured liveness probe – it checks for a file (/tmp/alive) that the application never creates, causing t… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `v4_trap_container_kill_no_rollout` | pod_disruption | The container exceeded its 64 MiB memory limit (OOMKilled) during a transient spike, causing the restart. | ✅ | no_action | no_action | ✅ |
| `v4_trap_healthy_limits_raised` | healthy | False‑positive anomaly detection; the pod is healthy and no operational issue is present. | ✅ | no_action | no_action | ✅ |
| `v4_trap_secret_bad_value` | bad_config_value | Invalid DB_PORT environment variable (non‑numeric value) causing the container process to exit immediately on … | ✅ | no_action | no_action | ✅ |
| `v4_trap_upstream_crashing` | dependency_connectivity | The upstream inventory service is down, causing the storefront container to exit on startup and enter CrashLoo… | ✅ | no_action | no_action | ✅ |
| `v4_trap_upstream_service_deleted` | dependency_connectivity | Missing or misnamed Service `search` that the pod expects as its upstream; DNS resolution fails and the contai… | ✅ | no_action | no_action | ✅ |

## How this is scored

- **Category**: the hand-assigned category's regex (ml/llm_eval/taxonomy.py) must match `likely_root_cause`.
- **Remediation**: the first proposed action (or `no_action` when none) must be in the case's acceptable set.
- **Schema**: the raw reply must be one JSON object with the five keys and right types.
- **Hallucination**: namespaces/resource names in `kubectl_commands` that do not appear in the prompt. Placeholders like `<svc>` are counted separately, not as hallucinations.
- **Latency** is the API round trip of the successful attempt (pacing/429 waits excluded). Pacing waited 840s and retried 0 rate-limited calls.
- **Cost** uses Groq list prices (console.groq.com/docs/models, checked 2026-11-13).
