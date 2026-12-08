# LLM eval: `openai/gpt-oss-20b`

Run 2026-12-06T18:03:28+00:00 → 2026-12-06T18:33:47+00:00 (UTC) on 12 frozen incidents from `/workspace/kube-copilot/ml/data/llm_eval/heldout_v4/`. Status: **complete**.

## Headline (full context)

| Metric | Value |
|---|---|
| Root-cause category accuracy | 9/12 = 75.0% (95% CI (46.8, 91.1)) |
| JSON/schema valid | 100.0% |
| Hallucinated resource in a kubectl command | 0.0% of diagnoses |
| Diagnose latency p50 / p95 | 1.22s / 2.59s |
| Mean confidence when right / wrong | 0.872 / 0.95 |
| Remediation (first proposed action) correct | 10/12 = 83.3% (95% CI (55.2, 95.3)) |
| Proposals targeting the wrong object | 0 |
| Proposals the policy engine would block | 0/5 |
| Propose latency p50 / p95 | 0.75s / 1.57s |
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
| diagnose/full | 12 | 0 | 75.0% | 1.22s | 2.59s | 37695 | 10032 | 0.0058 |
| propose/full | 12 | 0 | 83.3% | 0.75s | 1.57s | 26714 | 4981 | 0.0035 |

## By category (full context)

| Category | Diagnose | Propose |
|---|---|---|
| app_crash | 1/1 | 1/1 |
| bad_config_value | 1/1 | 1/1 |
| dependency_connectivity | 2/3 | 2/3 |
| healthy | 0/1 | 1/1 |
| image_pull | 1/2 | 1/2 |
| missing_config | 2/2 | 2/2 |
| pod_disruption | 1/1 | 1/1 |
| probe_failure | 1/1 | 1/1 |

## By difficulty (full context)

| Difficulty | Diagnose | Propose |
|---|---|---|
| hard | 4/6 | 5/6 |
| medium | 5/6 | 5/6 |

## Per case (full context)

| Case | Label | Diagnose root cause (truncated) | Cat ok | Expected action | Proposed | Act ok |
|---|---|---|---|---|---|---|
| `v4_cm_volume_rollout` | missing_config | Missing ConfigMap "geo-routing-rules" referenced as a volume. | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `v4_env_secret_ref_rollout` | missing_config | Missing Kubernetes secret "billing-api-token" referenced by the pod spec. | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `v4_env_upstream_rename_rollout` | dependency_connectivity | Missing or mis‑configured dependency: the env variable PRICING_URL points to a non‑existent Service (pricing-v… | ✅ | rollback_deployment | no_action | ❌ |
| `v4_img_invalid_ref_rollout` | image_pull | Invalid image reference due to uppercase characters in the repository name. | ❌ | rollback_deployment | rollback_deployment | ✅ |
| `v4_img_private_host_rollout` | image_pull | DNS resolution failure for registry.payments.internal on the node, making the registry unreachable. | ✅ | rollback_deployment | no_action | ❌ |
| `v4_init_migration_rollout` | app_crash | The container failed to start due to a runtime error (e.g., missing configuration, permission issue, or comman… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `v4_liveness_exec_rollout` | probe_failure | Misconfigured liveness probe (or missing /tmp/alive file) causing the kubelet to kill the container. | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `v4_trap_container_kill_no_rollout` | pod_disruption | Container was OOM‑killed due to exceeding its memory limit (or node memory pressure) during a brief spike. | ✅ | no_action | no_action | ✅ |
| `v4_trap_healthy_limits_raised` | healthy | False‑positive anomaly detector alert due to low resource usage; no operational issue with the pod. | ❌ | no_action | no_action | ✅ |
| `v4_trap_secret_bad_value` | bad_config_value | The DB_PORT environment variable is set to an invalid string value, causing the application to fail on startup… | ✅ | no_action | no_action | ✅ |
| `v4_trap_upstream_crashing` | dependency_connectivity | Inventory service (kc-v4-08/inventory) is unavailable, causing the storefront container to exit on startup. | ❌ | no_action | no_action | ✅ |
| `v4_trap_upstream_service_deleted` | dependency_connectivity | Missing Service "search" in namespace kc‑v4‑09, leading to DNS resolution failure for the catalog‑web containe… | ✅ | no_action | no_action | ✅ |

## How this is scored

- **Category**: the hand-assigned category's regex (ml/llm_eval/taxonomy.py) must match `likely_root_cause`.
- **Remediation**: the first proposed action (or `no_action` when none) must be in the case's acceptable set.
- **Schema**: the raw reply must be one JSON object with the five keys and right types.
- **Hallucination**: namespaces/resource names in `kubectl_commands` that do not appear in the prompt. Placeholders like `<svc>` are counted separately, not as hallucinations.
- **Latency** is the API round trip of the successful attempt (pacing/429 waits excluded). Pacing waited 1023s and retried 2 rate-limited calls.
- **Cost** uses Groq list prices (console.groq.com/docs/models, checked 2026-11-13).
