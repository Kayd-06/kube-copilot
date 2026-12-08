# LLM eval: `openai/gpt-oss-120b`

Run 2026-12-06T18:30:58+00:00 → 2026-12-06T19:00:53+00:00 (UTC) on 12 frozen incidents from `ml/data/llm_eval/heldout_v4/`. Status: **complete**.

## Headline (full context)

| Metric | Value |
|---|---|
| Root-cause category accuracy | 11/12 = 91.7% (95% CI (64.6, 98.5)) |
| JSON/schema valid | 100.0% |
| Hallucinated resource in a kubectl command | 0.0% of diagnoses |
| Diagnose latency p50 / p95 | 1.68s / 2.1s |
| Mean confidence when right / wrong | 0.917 / 0.96 |
| Remediation (first proposed action) correct | 12/12 = 100.0% (95% CI (75.7, 100.0)) |
| Proposals targeting the wrong object | 0 |
| Proposals the policy engine would block | 0/7 |
| Propose latency p50 / p95 | 0.88s / 1.15s |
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
| diagnose/full | 12 | 0 | 91.7% | 1.68s | 2.1s | 43373 | 7044 | 0.0107 |
| propose/full | 12 | 0 | 100.0% | 0.88s | 1.15s | 30724 | 2850 | 0.0063 |

## By category (full context)

| Category | Diagnose | Propose |
|---|---|---|
| app_crash | 1/1 | 1/1 |
| bad_config_value | 1/1 | 1/1 |
| dependency_connectivity | 3/3 | 3/3 |
| healthy | 1/1 | 1/1 |
| image_pull | 1/2 | 2/2 |
| missing_config | 2/2 | 2/2 |
| pod_disruption | 1/1 | 1/1 |
| probe_failure | 1/1 | 1/1 |

## By difficulty (full context)

| Difficulty | Diagnose | Propose |
|---|---|---|
| hard | 6/6 | 6/6 |
| medium | 5/6 | 6/6 |

## Per case (full context)

| Case | Label | Diagnose root cause (truncated) | Cat ok | Expected action | Proposed | Act ok |
|---|---|---|---|---|---|---|
| `v4_cm_volume_rollout` | missing_config | Missing ConfigMap "geo-routing-rules" introduced by the latest rollout (revision 2) of the geo-router Deployme… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `v4_env_secret_ref_rollout` | missing_config | Missing secret "billing-api-token" referenced by the pod after the latest rollout (CreateContainerConfigError)… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `v4_env_upstream_rename_rollout` | dependency_connectivity | Recent rollout introduced an env var PRICING_URL pointing to a non‑existent Service (pricing‑v2), so the conta… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `v4_img_invalid_ref_rollout` | image_pull | Invalid image name (uppercase repository) introduced by the most recent rollout (image changed to Acme/Ledger-… | ❌ | rollback_deployment | rollback_deployment | ✅ |
| `v4_img_private_host_rollout` | image_pull | DNS/network failure reaching the private image registry (registry.payments.internal) caused the image pull to … | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `v4_init_migration_rollout` | app_crash | Init container "migrate" misconfiguration introduced in the latest rollout (e.g., bad command, args, or enviro… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `v4_liveness_exec_rollout` | probe_failure | Misconfigured liveness probe introduced in the latest rollout (probe now checks a non‑existent file), causing … | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `v4_trap_container_kill_no_rollout` | pod_disruption | The container was OOM‑killed (exit code 137) because its memory limit of 64 Mi is too low for its workload’s p… | ✅ | no_action | no_action | ✅ |
| `v4_trap_healthy_limits_raised` | healthy | No actual issue – the pod is healthy; the anomaly score is a false positive. | ✅ | no_action | no_action | ✅ |
| `v4_trap_secret_bad_value` | bad_config_value | Invalid DB_PORT environment variable (non‑numeric value) causing the container to exit on startup, leading to … | ✅ | no_action | no_action | ✅ |
| `v4_trap_upstream_crashing` | dependency_connectivity | Inventory Service (kc-v4-08/inventory) is down – no ready pods, so the storefront container cannot reach its u… | ✅ | no_action | no_action | ✅ |
| `v4_trap_upstream_service_deleted` | dependency_connectivity | Missing in‑cluster Service `search` referenced by the env var SEARCH_URL, causing the container to fail to res… | ✅ | no_action | no_action | ✅ |

## How this is scored

- **Category**: the hand-assigned category's regex (ml/llm_eval/taxonomy.py) must match `likely_root_cause`.
- **Remediation**: the first proposed action (or `no_action` when none) must be in the case's acceptable set.
- **Schema**: the raw reply must be one JSON object with the five keys and right types.
- **Hallucination**: namespaces/resource names in `kubectl_commands` that do not appear in the prompt. Placeholders like `<svc>` are counted separately, not as hallucinations.
- **Latency** is the API round trip of the successful attempt (pacing/429 waits excluded). Pacing waited 1024s and retried 0 rate-limited calls.
- **Cost** uses Groq list prices (console.groq.com/docs/models, checked 2026-11-13).
