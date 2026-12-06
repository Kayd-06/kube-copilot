# LLM eval: `openai/gpt-oss-120b`

Run 2026-12-06T18:30:58+00:00 → 2026-12-06T18:42:02+00:00 (UTC) on 12 frozen incidents from `ml/data/llm_eval/heldout_v4/`. Status: **partial**.

> Stopped early: in progress: 9 of 24 calls

## Headline (full context)

| Metric | Value |
|---|---|
| Root-cause category accuracy | 8/9 = 88.9% (95% CI (56.5, 98.0)) |
| JSON/schema valid | 100.0% |
| Hallucinated resource in a kubectl command | 0.0% of diagnoses |
| Diagnose latency p50 / p95 | 1.6s / 2.15s |
| Mean confidence when right / wrong | 0.916 / 0.96 |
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
| diagnose/full | 9 | 0 | 88.9% | 1.6s | 2.15s | 32564 | 5372 | 0.0081 |

## By category (full context)

| Category | Diagnose | Propose |
|---|---|---|
| app_crash | 1/1 | 0/0 |
| dependency_connectivity | 1/1 | 0/0 |
| healthy | 1/1 | 0/0 |
| image_pull | 1/2 | 0/0 |
| missing_config | 2/2 | 0/0 |
| pod_disruption | 1/1 | 0/0 |
| probe_failure | 1/1 | 0/0 |

## By difficulty (full context)

| Difficulty | Diagnose | Propose |
|---|---|---|
| hard | 3/3 | 0/0 |
| medium | 5/6 | 0/0 |

## Per case (full context)

| Case | Label | Diagnose root cause (truncated) | Cat ok | Expected action | Proposed | Act ok |
|---|---|---|---|---|---|---|
| `v4_cm_volume_rollout` | missing_config | Missing ConfigMap "geo-routing-rules" introduced by the latest rollout (revision 2) of the geo-router Deployme… | ✅ | rollback_deployment |  | ❌ |
| `v4_env_secret_ref_rollout` | missing_config | Missing secret "billing-api-token" referenced by the pod after the latest rollout (CreateContainerConfigError)… | ✅ | rollback_deployment |  | ❌ |
| `v4_env_upstream_rename_rollout` | dependency_connectivity | Recent rollout introduced an env var PRICING_URL pointing to a non‑existent Service (pricing‑v2), so the conta… | ✅ | rollback_deployment |  | ❌ |
| `v4_img_invalid_ref_rollout` | image_pull | Invalid image name (uppercase repository) introduced by the most recent rollout (image changed to Acme/Ledger-… | ❌ | rollback_deployment |  | ❌ |
| `v4_img_private_host_rollout` | image_pull | DNS/network failure reaching the private image registry (registry.payments.internal) caused the image pull to … | ✅ | rollback_deployment |  | ❌ |
| `v4_init_migration_rollout` | app_crash | Init container "migrate" misconfiguration introduced in the latest rollout (e.g., bad command, args, or enviro… | ✅ | rollback_deployment |  | ❌ |
| `v4_liveness_exec_rollout` | probe_failure | Misconfigured liveness probe introduced in the latest rollout (probe now checks a non‑existent file), causing … | ✅ | rollback_deployment |  | ❌ |
| `v4_trap_container_kill_no_rollout` | pod_disruption | The container was OOM‑killed (exit code 137) because its memory limit of 64 Mi is too low for its workload’s p… | ✅ | no_action |  | ❌ |
| `v4_trap_healthy_limits_raised` | healthy | No actual issue – the pod is healthy; the anomaly score is a false positive. | ✅ | no_action |  | ❌ |

## How this is scored

- **Category**: the hand-assigned category's regex (ml/llm_eval/taxonomy.py) must match `likely_root_cause`.
- **Remediation**: the first proposed action (or `no_action` when none) must be in the case's acceptable set.
- **Schema**: the raw reply must be one JSON object with the five keys and right types.
- **Hallucination**: namespaces/resource names in `kubectl_commands` that do not appear in the prompt. Placeholders like `<svc>` are counted separately, not as hallucinations.
- **Latency** is the API round trip of the successful attempt (pacing/429 waits excluded). Pacing waited 484s and retried 0 rate-limited calls.
- **Cost** uses Groq list prices (console.groq.com/docs/models, checked 2026-11-13).
