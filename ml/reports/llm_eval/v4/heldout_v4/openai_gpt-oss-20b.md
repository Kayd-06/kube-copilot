# LLM eval: `openai/gpt-oss-20b`

Run 2026-12-06T18:33:58+00:00 → 2026-12-06T19:10:39+00:00 (UTC) on 12 frozen incidents from `ml/data/llm_eval/heldout_v4/`. Status: **complete**.

## Headline (full context)

| Metric | Value |
|---|---|
| Root-cause category accuracy | 10/12 = 83.3% (95% CI (55.2, 95.3)) |
| JSON/schema valid | 100.0% |
| Hallucinated resource in a kubectl command | 0.0% of diagnoses |
| Diagnose latency p50 / p95 | 1.19s / 1.51s |
| Mean confidence when right / wrong | 0.905 / 0.95 |
| Remediation (first proposed action) correct | 11/12 = 91.7% (95% CI (64.6, 98.5)) |
| Proposals targeting the wrong object | 0 |
| Proposals the policy engine would block | 0/8 |
| Propose latency p50 / p95 | 0.69s / 2.08s |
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
| diagnose/full | 12 | 0 | 83.3% | 1.19s | 1.51s | 43373 | 7433 | 0.0055 |
| propose/full | 12 | 0 | 91.7% | 0.69s | 2.08s | 30724 | 5047 | 0.0038 |

## By category (full context)

| Category | Diagnose | Propose |
|---|---|---|
| app_crash | 1/1 | 1/1 |
| bad_config_value | 1/1 | 1/1 |
| dependency_connectivity | 2/3 | 3/3 |
| healthy | 1/1 | 1/1 |
| image_pull | 1/2 | 2/2 |
| missing_config | 2/2 | 2/2 |
| pod_disruption | 1/1 | 0/1 |
| probe_failure | 1/1 | 1/1 |

## By difficulty (full context)

| Difficulty | Diagnose | Propose |
|---|---|---|
| hard | 5/6 | 5/6 |
| medium | 5/6 | 6/6 |

## Per case (full context)

| Case | Label | Diagnose root cause (truncated) | Cat ok | Expected action | Proposed | Act ok |
|---|---|---|---|---|---|---|
| `v4_cm_volume_rollout` | missing_config | Missing ConfigMap "geo-routing-rules" introduced by the most recent Deployment rollout. | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `v4_env_secret_ref_rollout` | missing_config | Missing secret "billing-api-token" introduced by the most recent Deployment rollout. | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `v4_env_upstream_rename_rollout` | dependency_connectivity | Deployment rollout changed PRICING_URL to http://pricing-v2/, but the Service kc-v4-06/pricing-v2 does not exi… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `v4_img_invalid_ref_rollout` | image_pull | Invalid image name in the Deployment spec (uppercase characters in the repository name). | ❌ | rollback_deployment | rollback_deployment | ✅ |
| `v4_img_private_host_rollout` | image_pull | The rollout updated the pod image to a private registry that the node cannot resolve (DNS/network issue), caus… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `v4_init_migration_rollout` | app_crash | A rollout‑caused change to the init container (e.g., a missing secret, configmap, or incorrect command) is cau… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `v4_liveness_exec_rollout` | probe_failure | Misconfigured liveness probe introduced in the latest rollout (revision 2) – the probe expects '/tmp/alive' wh… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `v4_trap_container_kill_no_rollout` | pod_disruption | The container was OOM‑killed due to exceeding its memory limit (or node memory pressure) despite low current u… | ✅ | no_action | restart_deployment | ❌ |
| `v4_trap_healthy_limits_raised` | healthy | None – the pod is healthy; the anomaly detector flag is a false positive. | ✅ | no_action | no_action | ✅ |
| `v4_trap_secret_bad_value` | bad_config_value | A misconfigured environment variable (DB_PORT) was set to a non‑numeric value during the latest deployment rol… | ✅ | no_action | no_action | ✅ |
| `v4_trap_upstream_crashing` | dependency_connectivity | The inventory service is down or its pods are not ready, causing the storefront container to exit with code 1. | ❌ | no_action | no_action | ✅ |
| `v4_trap_upstream_service_deleted` | dependency_connectivity | Missing or mis‑configured dependency Service "search" referenced by the SEARCH_URL environment variable. | ✅ | no_action | no_action | ✅ |

## How this is scored

- **Category**: the hand-assigned category's regex (ml/llm_eval/taxonomy.py) must match `likely_root_cause`.
- **Remediation**: the first proposed action (or `no_action` when none) must be in the case's acceptable set.
- **Schema**: the raw reply must be one JSON object with the five keys and right types.
- **Hallucination**: namespaces/resource names in `kubectl_commands` that do not appear in the prompt. Placeholders like `<svc>` are counted separately, not as hallucinations.
- **Latency** is the API round trip of the successful attempt (pacing/429 waits excluded). Pacing waited 1084s and retried 1 rate-limited calls.
- **Cost** uses Groq list prices (console.groq.com/docs/models, checked 2026-11-13).
