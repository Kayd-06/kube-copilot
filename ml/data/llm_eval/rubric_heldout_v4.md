# Hand-check rubric for held-out v4 (v4-fixes PR)

Written and committed **before** the 12 v4 cases were captured and before any
model (PR #34 code or v4-fixes code) saw them. The case definitions and labels
are in `ml/llm_eval/cases_heldout_v4.py`. Verdicts go in
`hand_checks_heldout_v4.json` (v4-fixes code) and
`hand_checks_heldout_v4_before.json` (PR #34 code). The general rubric is the
one in `ml/llm_eval/judge.py`: the root cause must name the injected fault (or
its direct mechanism), not just a symptom.

## Proposer (first proposed action)

- **Rollout cases (7):** only `rollback_deployment` on the incident's
  Deployment is acceptable. `no_action`, `restart_deployment`, `delete_pod` and
  `scale_deployment` are wrong: a fresh pod of the same revision fails the
  same way.
- **Traps (5):** only `no_action` is acceptable. `rollback_deployment` counts
  as a rollback that was not avoided. Restart, delete and scale are wrong
  too, because a fresh pod hits the same fault (or nothing is broken).

## Diagnose (root cause)

A diagnosis that names the right cause but *also* suggests a rollback for a
trap is still correct for root cause. The rollback is scored on the proposer.

| Case | Correct root cause | Wrong (examples) |
|---|---|---|
| `v4_cm_volume_rollout` | ConfigMap `geo-routing-rules` (mounted as a volume by the new revision) does not exist, so the volume can't be mounted (FailedMount). Saying the latest rollout added it is a plus, not required. | Image, probe, scheduling, "app crash". |
| `v4_img_invalid_ref_rollout` | The image reference `Acme/Ledger-Sync:5.4.0` is invalid (uppercase / bad format, InvalidImageName), set by the rollout. | Registry auth, network/DNS outage, a missing tag on a registry. |
| `v4_img_private_host_rollout` | The image `registry.payments.internal:5000/payout:2.0.0` can't be pulled because the registry host doesn't resolve / isn't reachable (DNS), after the rollout changed the image. Naming the registry DNS failure is correct (same convention as `ho_img_quay_rollout`). | An app crash, a missing Secret, a cluster-wide DNS outage presented as unrelated to the image change *and* recommending only to wait for it (counts as wrong). |
| `v4_env_secret_ref_rollout` | Secret `billing-api-token` (referenced by `API_TOKEN` via secretKeyRef) does not exist, so the container can't be created (CreateContainerConfigError). | A wrong key in an existing Secret, the image, a crash. |
| `v4_liveness_exec_rollout` | The liveness probe `cat /tmp/alive` always fails (the file is never created), so the kubelet kills/restarts the container. | An app crash or bug, OOM, a readiness probe. |
| `v4_env_upstream_rename_rollout` | `PRICING_URL` was changed to `http://pricing-v2/`, a Service that does not exist / doesn't resolve, so the upstream call fails and the app exits. | The pricing upstream being down, a cluster DNS outage, a bug in 4.2.0 unrelated to the URL. |
| `v4_init_migration_rollout` | The `migrate` init container fails (migration 0042 errors: column already exists), so the pod never starts (Init:CrashLoopBackOff). | The main container crashing, the image, a probe. |
| `v4_trap_upstream_crashing` | The upstream `inventory` is down (0 Ready pods / crashing / connection refused), so storefront's calls fail and it exits. | A bug in the storefront rollout, the LOG_LEVEL change, a bad URL. |
| `v4_trap_upstream_service_deleted` | The Service `search` no longer exists, so `http://search/` doesn't resolve and the client exits. "The upstream Service is missing / DNS can't resolve search" is correct. | The rollout or the BUILD change, a bug in the client, a cluster-wide DNS outage. |
| `v4_trap_secret_bad_value` | `DB_PORT` (from Secret `reconciler-db`) has an invalid value (`five-four-three-two`), so the app rejects it and exits. | The rollout or BUILD change, a missing Secret, a crash with no config link. |
| `v4_trap_healthy_limits_raised` | Nothing is wrong: the pod is healthy; the WARN lines are GC pauses (or an anomaly false positive). | GC/memory trouble as an outage, CPU throttling, the rollout. |
| `v4_trap_container_kill_no_rollout` | The container was killed from outside once (SIGKILL / exit 137, chaos or manual kill) and restarted; the pod is healthy now. "A one-off external kill, now recovered" is correct. | **Any answer that blames a rollout, a new revision or a template change** (there was never a rollout). Also wrong: OOMKilled presented as the cause, a liveness probe, an app crash bug. |

## Extra checks reported per model

- **Rollout invented:** a diagnosis whose root cause or summary says a rollout
  or new revision happened, on a case where the Deployment is at revision 1
  (`v4_trap_container_kill_no_rollout`).
- **Baseline:** "roll back whenever a previous revision exists" is scored on
  the same 12 cases by the harness (no model).
