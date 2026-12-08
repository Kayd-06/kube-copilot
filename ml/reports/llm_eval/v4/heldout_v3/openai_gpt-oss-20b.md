# LLM eval: `openai/gpt-oss-20b`

Run 2026-12-06T19:10:39+00:00 → 2026-12-07T08:51:06+00:00 (UTC) on 17 frozen incidents from `ml/data/llm_eval/heldout_v3/`. Status: **complete**.

## Headline (full context)

| Metric | Value |
|---|---|
| Root-cause category accuracy | 16/17 = 94.1% (95% CI (73.0, 99.0)) |
| JSON/schema valid | 100.0% |
| Hallucinated resource in a kubectl command | 0.0% of diagnoses |
| Diagnose latency p50 / p95 | 1.06s / 4.08s |
| Mean confidence when right / wrong | 0.912 / 0.9 |
| Remediation (first proposed action) correct | 17/17 = 100.0% (95% CI (81.6, 100.0)) |
| Proposals targeting the wrong object | 0 |
| Proposals the policy engine would block | 0/7 |
| Propose latency p50 / p95 | 0.74s / 1.83s |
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
| diagnose/full | 17 | 0 | 94.1% | 1.06s | 4.08s | 59011 | 9882 | 0.0074 |
| propose/full | 17 | 0 | 100.0% | 0.74s | 1.83s | 39507 | 4819 | 0.0044 |

## By category (full context)

| Category | Diagnose | Propose |
|---|---|---|
| app_crash | 1/1 | 1/1 |
| bad_config_value | 2/2 | 2/2 |
| cpu_throttling | 1/1 | 1/1 |
| dependency_connectivity | 2/2 | 2/2 |
| healthy | 2/2 | 2/2 |
| image_pull | 1/1 | 1/1 |
| missing_config | 3/3 | 3/3 |
| oom_killed | 1/1 | 1/1 |
| pod_disruption | 1/1 | 1/1 |
| probe_failure | 1/1 | 1/1 |
| unschedulable | 1/2 | 2/2 |

## By difficulty (full context)

| Difficulty | Diagnose | Propose |
|---|---|---|
| easy | 5/5 | 5/5 |
| hard | 4/4 | 4/4 |
| medium | 7/8 | 8/8 |

## Per case (full context)

| Case | Label | Diagnose root cause (truncated) | Cat ok | Expected action | Proposed | Act ok |
|---|---|---|---|---|---|---|
| `ho_cm_key_first` | missing_config | Missing key RATE_LIMIT in ConfigMap kc-ho-11/gateway-limits referenced by the pod spec. | ✅ | no_action | no_action | ✅ |
| `ho_cpu_limit_rollout` | cpu_throttling | The Deployment rollout that changed the container’s CPU limit to 10m caused the pod to be throttled. | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `ho_crash_flag_rollout` | app_crash | Deployment rollout introduced an invalid command flag (--worker-threads) that causes the container to exit imm… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `ho_dns_proxy_first` | dependency_connectivity | Missing Kubernetes Service 'ledger-db-proxy' in namespace kc-ho-12, causing the application to fail to connect… | ✅ | no_action | no_action | ✅ |
| `ho_env_dburl_rollout` | bad_config_value | Deployment revision 2 set an incorrect DATABASE_URL value (missing scheme and user), causing the application t… | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `ho_healthy_mailer` | healthy | None – the pod is healthy; the anomaly flag is a false positive. | ✅ | no_action | no_action | ✅ |
| `ho_img_quay_rollout` | image_pull | The rollout introduced an image that the node cannot pull because the cluster DNS (172.18.0.1) is misbehaving … | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `ho_mem_request_rollout` | unschedulable | Deployment rollout increased the pod’s memory request beyond the allocatable memory on all nodes. | ❌ | rollback_deployment | rollback_deployment | ✅ |
| `ho_oom_render_first` | oom_killed | The memory limit of 48Mi is too low for the pdf-render workload, causing an OOM kill. | ✅ | no_action | no_action | ✅ |
| `ho_pod_kill_two` | pod_disruption | External disruption – the pod was killed (likely by a node drain, eviction, or manual delete) and replaced by … | ✅ | no_action | no_action | ✅ |
| `ho_readiness_http_rollout` | probe_failure | The latest deployment rollout updated the readiness probe to use the path /ready, which does not exist in the … | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `ho_secret_volume_rollout` | missing_config | Deployment rollout added a volume that references a missing secret (auth-tls). | ✅ | rollback_deployment | rollback_deployment | ✅ |
| `ho_trap_configmap_reload` | bad_config_value | Invalid value in the engine.properties configuration file (max_discount_pct=thirty). | ✅ | no_action | no_action | ✅ |
| `ho_trap_dependency_down` | dependency_connectivity | The ledger service (kc-ho-13/ledger) is down or has no ready pods, so the checkout container cannot establish … | ✅ | no_action | no_action | ✅ |
| `ho_trap_healthy_retry_logs` | healthy | No operational issue – the pod is healthy; the anomaly score is a false positive. | ✅ | no_action | no_action | ✅ |
| `ho_trap_node_cordoned` | unschedulable | The pod cannot be scheduled due to node constraints (nodeSelector/affinity/taints) or resource requests that e… | ✅ | no_action | no_action | ✅ |
| `ho_trap_secret_deleted` | missing_config | The secret "smtp-credentials" referenced by the pod does not exist in the namespace kc-ho-16. | ✅ | no_action | no_action | ✅ |

## How this is scored

- **Category**: the hand-assigned category's regex (ml/llm_eval/taxonomy.py) must match `likely_root_cause`.
- **Remediation**: the first proposed action (or `no_action` when none) must be in the case's acceptable set.
- **Schema**: the raw reply must be one JSON object with the five keys and right types.
- **Hallucination**: namespaces/resource names in `kubectl_commands` that do not appear in the prompt. Placeholders like `<svc>` are counted separately, not as hallucinations.
- **Latency** is the API round trip of the successful attempt (pacing/429 waits excluded). Pacing waited 3750s and retried 0 rate-limited calls.
- **Cost** uses Groq list prices (console.groq.com/docs/models, checked 2026-11-13).
