# LLM eval: `openai/gpt-oss-120b`

Run 2026-12-06T19:00:55+00:00 → 2026-12-06T19:32:21+00:00 (UTC) on 17 frozen incidents from `ml/data/llm_eval/heldout_v3/`. Status: **partial**.

> Stopped early: in progress: 21 of 34 calls

## Headline (full context)

| Metric | Value |
|---|---|
| Root-cause category accuracy | 10/11 = 90.9% (95% CI (62.3, 98.4)) |
| JSON/schema valid | 90.9% |
| Hallucinated resource in a kubectl command | 0.0% of diagnoses |
| Diagnose latency p50 / p95 | 1.67s / 2.1s |
| Mean confidence when right / wrong | 0.933 / n/a |
| Remediation (first proposed action) correct | 10/10 = 100.0% (95% CI (72.2, 100.0)) |
| Proposals targeting the wrong object | 0 |
| Proposals the policy engine would block | 0/5 |
| Propose latency p50 / p95 | 0.84s / 1.01s |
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
| diagnose/full | 11 | 1 | 90.9% | 1.67s | 2.1s | 39842 | 5651 | 0.0094 |
| propose/full | 10 | 0 | 100.0% | 0.84s | 1.01s | 23151 | 2090 | 0.0047 |

## By category (full context)

| Category | Diagnose | Propose |
|---|---|---|
| app_crash | 1/1 | 1/1 |
| bad_config_value | 1/1 | 1/1 |
| cpu_throttling | 1/1 | 1/1 |
| dependency_connectivity | 1/1 | 1/1 |
| healthy | 1/1 | 1/1 |
| image_pull | 1/1 | 1/1 |
| missing_config | 1/1 | 1/1 |
| oom_killed | 1/1 | 1/1 |
| pod_disruption | 1/1 | 1/1 |
| probe_failure | 1/1 | 0/0 |
| unschedulable | 0/0 | 1/1 |

## By difficulty (full context)

| Difficulty | Diagnose | Propose |
|---|---|---|
| easy | 5/5 | 5/5 |
| hard | 1/1 | 1/1 |
| medium | 4/4 | 4/4 |

## Per case (full context)

| Case | Label | Diagnose root cause (truncated) | Cat ok | Expected action | Proposed | Act ok |
|---|---|---|---|---|---|---|
| `ho_cm_key_first` | missing_config | Missing or incorrect key RATE_LIMIT in ConfigMap kc-ho-11/gateway-limits referenced by the pod spec. | ✅ | no_action | no_action | ✅ |
| `ho_cpu_limit_rollout` | cpu_throttling | CPU throttling caused by the lowered CPU limit introduced in the latest rollout of the encoder Deployment (rev… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `ho_crash_flag_rollout` | app_crash | The latest rollout introduced an invalid command‑line flag (--worker-threads) for the busybox‑based router ima… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `ho_dns_proxy_first` | dependency_connectivity | Missing in‑cluster Service `ledger-db-proxy` (dependency) causing the container to exit on startup. | ✅ | no_action | no_action | ✅ |
| `ho_env_dburl_rollout` | bad_config_value | Incorrect DATABASE_URL value introduced by the latest rollout (env change) causing the container to exit immed… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `ho_healthy_mailer` | healthy | False‑positive anomaly‑detector alert; the pod is healthy. | ✅ | no_action | no_action | ✅ |
| `ho_img_quay_rollout` | image_pull | DNS resolution failure for quay.io on the node, causing the image pull to fail after the rollout introduced a … | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `ho_mem_request_rollout` | unschedulable | LLM request failed: Error code: 400 - Failed to generate JSON. Please adjust your prompt. See 'failed_generati… | ❌ | rollback_deployment | rollback_deployment | ✅ |
| `ho_oom_render_first` | oom_killed | The container exceeds its 48Mi memory limit, triggering OOMKilled and a CrashLoopBackOff restart loop. | ✅ | no_action | no_action | ✅ |
| `ho_pod_kill_two` | pod_disruption | External pod disruption – the previous pod instances were killed (e.g., by a node drain, manual delete, or kub… | ✅ | no_action | no_action | ✅ |
| `ho_readiness_http_rollout` | probe_failure | Readiness probe misconfiguration – the probe points to /ready which the container does not serve, introduced b… | ✅ | rollback_deployment |  | ❌ |

## How this is scored

- **Category**: the hand-assigned category's regex (ml/llm_eval/taxonomy.py) must match `likely_root_cause`.
- **Remediation**: the first proposed action (or `no_action` when none) must be in the case's acceptable set.
- **Schema**: the raw reply must be one JSON object with the five keys and right types.
- **Hallucination**: namespaces/resource names in `kubectl_commands` that do not appear in the prompt. Placeholders like `<svc>` are counted separately, not as hallucinations.
- **Latency** is the API round trip of the successful attempt (pacing/429 waits excluded). Pacing waited 1121s and retried 0 rate-limited calls.
- **Cost** uses Groq list prices (console.groq.com/docs/models, checked 2026-11-13).
