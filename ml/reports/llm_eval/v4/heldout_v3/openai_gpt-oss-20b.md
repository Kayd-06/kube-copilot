# LLM eval: `openai/gpt-oss-20b`

Run 2026-12-06T19:10:39+00:00 → 2026-12-06T19:16:49+00:00 (UTC) on 17 frozen incidents from `ml/data/llm_eval/heldout_v3/`. Status: **partial**.

> Stopped early: in progress: 11 of 34 calls

## Headline (full context)

| Metric | Value |
|---|---|
| Root-cause category accuracy | 6/6 = 100.0% (95% CI (61.0, 100.0)) |
| JSON/schema valid | 100.0% |
| Hallucinated resource in a kubectl command | 0.0% of diagnoses |
| Diagnose latency p50 / p95 | 1.05s / 1.12s |
| Mean confidence when right / wrong | 0.925 / n/a |
| Remediation (first proposed action) correct | 5/5 = 100.0% (95% CI (56.6, 100.0)) |
| Proposals targeting the wrong object | 0 |
| Proposals the policy engine would block | 0/3 |
| Propose latency p50 / p95 | 0.84s / 1.03s |
| RAG: correct runbook in top-5 | 92.3% of 13 cases (hit@1 76.9%, MRR 0.821) |

## Model-free baselines on the same cases

| Baseline | Accuracy |
|---|---|
| Category from a pod-reason lookup table | 52.9% |
| Remediation: always `no_action` | 58.8% |
| Remediation: rollback if a previous revision exists, else `no_action` | 70.6% |

## All runs

| Task / variant | Cases | Errors | Accuracy | p50 | p95 | Prompt tok | Completion tok | Cost (USD) |
|---|---|---|---|---|---|---|---|---|
| diagnose/full | 6 | 0 | 100.0% | 1.05s | 1.12s | 20739 | 3222 | 0.0025 |
| propose/full | 5 | 0 | 100.0% | 0.84s | 1.03s | 11315 | 1676 | 0.0014 |

## By category (full context)

| Category | Diagnose | Propose |
|---|---|---|
| app_crash | 1/1 | 1/1 |
| bad_config_value | 1/1 | 1/1 |
| cpu_throttling | 1/1 | 1/1 |
| dependency_connectivity | 1/1 | 1/1 |
| healthy | 1/1 | 0/0 |
| missing_config | 1/1 | 1/1 |

## By difficulty (full context)

| Difficulty | Diagnose | Propose |
|---|---|---|
| easy | 3/3 | 3/3 |
| hard | 1/1 | 1/1 |
| medium | 2/2 | 1/1 |

## Per case (full context)

| Case | Label | Diagnose root cause (truncated) | Cat ok | Expected action | Proposed | Act ok |
|---|---|---|---|---|---|---|
| `ho_cm_key_first` | missing_config | Missing key RATE_LIMIT in ConfigMap kc-ho-11/gateway-limits referenced by the pod spec. | ✅ | no_action | no_action | ✅ |
| `ho_cpu_limit_rollout` | cpu_throttling | The Deployment rollout that changed the container’s CPU limit to 10m caused the pod to be throttled. | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `ho_crash_flag_rollout` | app_crash | Deployment rollout introduced an invalid command flag (--worker-threads) that causes the container to exit imm… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `ho_dns_proxy_first` | dependency_connectivity | Missing Kubernetes Service 'ledger-db-proxy' in namespace kc-ho-12, causing the application to fail to connect… | ✅ | no_action | no_action | ✅ |
| `ho_env_dburl_rollout` | bad_config_value | Deployment revision 2 set an incorrect DATABASE_URL value (missing scheme and user), causing the application t… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `ho_healthy_mailer` | healthy | None – the pod is healthy; the anomaly flag is a false positive. | ✅ | no_action |  | ❌ |

## How this is scored

- **Category**: the hand-assigned category's regex (ml/llm_eval/taxonomy.py) must match `likely_root_cause`.
- **Remediation**: the first proposed action (or `no_action` when none) must be in the case's acceptable set.
- **Schema**: the raw reply must be one JSON object with the five keys and right types.
- **Hallucination**: namespaces/resource names in `kubectl_commands` that do not appear in the prompt. Placeholders like `<svc>` are counted separately, not as hallucinations.
- **Latency** is the API round trip of the successful attempt (pacing/429 waits excluded). Pacing waited 360s and retried 0 rate-limited calls.
- **Cost** uses Groq list prices (console.groq.com/docs/models, checked 2026-11-13).
