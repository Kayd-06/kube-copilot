# LLM eval: `openai/gpt-oss-20b`

Run 2026-12-06T18:33:58+00:00 → 2026-12-06T18:41:59+00:00 (UTC) on 12 frozen incidents from `ml/data/llm_eval/heldout_v4/`. Status: **partial**.

> Stopped early: in progress: 6 of 24 calls

## Headline (full context)

| Metric | Value |
|---|---|
| Root-cause category accuracy | 5/6 = 83.3% (95% CI (43.6, 97.0)) |
| JSON/schema valid | 100.0% |
| Hallucinated resource in a kubectl command | 0.0% of diagnoses |
| Diagnose latency p50 / p95 | 1.19s / 1.53s |
| Mean confidence when right / wrong | 0.9 / 0.95 |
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
| diagnose/full | 6 | 0 | 83.3% | 1.19s | 1.53s | 19108 | 3484 | 0.0025 |

## By category (full context)

| Category | Diagnose | Propose |
|---|---|---|
| app_crash | 1/1 | 0/0 |
| dependency_connectivity | 1/1 | 0/0 |
| image_pull | 1/2 | 0/0 |
| missing_config | 2/2 | 0/0 |

## By difficulty (full context)

| Difficulty | Diagnose | Propose |
|---|---|---|
| hard | 1/1 | 0/0 |
| medium | 4/5 | 0/0 |

## Per case (full context)

| Case | Label | Diagnose root cause (truncated) | Cat ok | Expected action | Proposed | Act ok |
|---|---|---|---|---|---|---|
| `v4_cm_volume_rollout` | missing_config | Missing ConfigMap "geo-routing-rules" introduced by the most recent Deployment rollout. | ✅ | rollback_deployment |  | ❌ |
| `v4_env_secret_ref_rollout` | missing_config | Missing secret "billing-api-token" introduced by the most recent Deployment rollout. | ✅ | rollback_deployment |  | ❌ |
| `v4_env_upstream_rename_rollout` | dependency_connectivity | Deployment rollout changed PRICING_URL to http://pricing-v2/, but the Service kc-v4-06/pricing-v2 does not exi… | ✅ | rollback_deployment |  | ❌ |
| `v4_img_invalid_ref_rollout` | image_pull | Invalid image name in the Deployment spec (uppercase characters in the repository name). | ❌ | rollback_deployment |  | ❌ |
| `v4_img_private_host_rollout` | image_pull | The rollout updated the pod image to a private registry that the node cannot resolve (DNS/network issue), caus… | ✅ | rollback_deployment |  | ❌ |
| `v4_init_migration_rollout` | app_crash | A rollout‑caused change to the init container (e.g., a missing secret, configmap, or incorrect command) is cau… | ✅ | rollback_deployment |  | ❌ |

## How this is scored

- **Category**: the hand-assigned category's regex (ml/llm_eval/taxonomy.py) must match `likely_root_cause`.
- **Remediation**: the first proposed action (or `no_action` when none) must be in the case's acceptable set.
- **Schema**: the raw reply must be one JSON object with the five keys and right types.
- **Hallucination**: namespaces/resource names in `kubectl_commands` that do not appear in the prompt. Placeholders like `<svc>` are counted separately, not as hallucinations.
- **Latency** is the API round trip of the successful attempt (pacing/429 waits excluded). Pacing waited 302s and retried 0 rate-limited calls.
- **Cost** uses Groq list prices (console.groq.com/docs/models, checked 2026-11-13).
