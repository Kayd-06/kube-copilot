# LLM eval v4 (v4-fixes PR): rollout evidence, scoped dependency rule, fresh held-out set

"Before" is the PR #34 code (`main` @ `9be0b5e`). "After" is this PR. All runs
are on Groq's free tier, one run per model, with the same scoring code. Every
Diagnose answer was hand-checked against the injected fault.

## What changed

PR #34 left three regressions on `heldout_v3`:

- `ho_secret_volume_rollout` (120b): the rollout added a mount of a Secret that
  doesn't exist; the agent answered `no_action` ("create the secret").
- `ho_img_quay_rollout` (20b): a registry DNS failure after an image change was
  treated as an external dependency outage (`no_action`).
- `ho_pod_kill_two` (120b): Diagnose blamed a rollout that never happened.

The fix is general (no case names in the code):

- `backend/app/rollout.py` computes **rollout evidence** from the Deployment's
  ReplicaSet revisions and the pod-template diff:
  - `NO ROLLOUT`: the Deployment is at revision 1.
  - `LINKED` / `ROLLOUT-CAUSED`: a failure signal points at a field the latest
    rollout changed. Examples: a pull error for the image the rollout
    introduced; a missing Secret, ConfigMap, volume or key the rollout started
    to reference; a failing probe it added; an OOM or throttling after it
    lowered a limit; a crash after it changed the command; an error line naming
    an env var it changed; an env URL it pointed at a missing Service; a
    failing init container it added.
  - `NOT LINKED`: the pod is failing, but nothing points at a changed field.
- Diagnose now receives the owning Deployment (it used to see no rollout
  information at all) and gets a rule for the rollout evidence.
- The dependency rule (Diagnose and proposer) now applies only to the in-cluster
  Services in the dependency check, only when one is `DOWN NOW` or `MISSING`,
  and only when the rollout evidence is not `LINKED`. A Secret, ConfigMap,
  volume, image or registry is explicitly not a "dependency".

## Held-out v4 (fresh, the headline)

12 new incidents captured live on kind with Chaos Mesh: 7 failures a rollout
caused (rollback is right) and 5 traps (rollback is wrong). The cases,
labels and rubric (`ml/data/llm_eval/rubric_heldout_v4.md`) were committed in
`02b5606`, and the fixtures in `fa5ea0f`, both before any model run. None of
these cases was used to write the prompts.

| | 120b before | 120b after | 20b before | 20b after |
|---|---|---|---|---|
| Root cause, hand-checked | 11/12 | 11/12 | 10/12 | 10/12 |
| Root cause, regex | 12/12 | 11/12 | 9/12 | 10/12 |
| Remediation acceptable | 10/12 | **12/12** | 10/12 | **11/12** |
| Rollouts where rollback is right (7) | 5/7 | **7/7** | 5/7 | **7/7** |
| Traps: acceptable action, `no_action` (5) | 5/5 | 5/5 | 5/5 | 4/5 |
| Traps: rollback avoided (5) | 5/5 | 5/5 | 5/5 | 5/5 |
| Diagnoses that invent a rollout | 0 | 0 | 0 | 0 |
| Baseline: roll back whenever a previous revision exists | 8/12 | 8/12 | 8/12 | 8/12 |
| Request errors | 0 | 0 | 0 | 0 |

Reports: `heldout_v4_before/` and `heldout_v4/`. Hand checks:
`hand_checks_heldout_v4_before.json` and `hand_checks_heldout_v4.json`.
Tables: `make eval-compare-v4` (the first block).

**The regression families reproduced on fresh data with the PR #34 code,
and the fix removed them:**

- `v4_img_private_host_rollout` (20b): with the PR #34 code, `no_action`
  ("the registry is unreachable, rollback won't help"). Now `rollback_deployment`.
- `v4_env_upstream_rename_rollout` (both models): the rollout pointed
  `PRICING_URL` at a Service that doesn't exist. With the PR #34 code, both
  models said "restore the missing dependency" (`no_action`). Now both roll back.
- `v4_cm_volume_rollout` (120b): the rollout mounted a ConfigMap that doesn't
  exist. With the PR #34 code, `no_action`. Now `rollback_deployment`.

**New problems with this PR:**

- `v4_trap_secret_bad_value` (20b Diagnose): it now says DB_PORT was set to the
  bad value "during the latest deployment rollout". The rollout only changed
  BUILD; the Secret was edited afterwards. The proposer still chose
  `no_action`. With the PR #34 code, this diagnosis was right.
- `v4_trap_container_kill_no_rollout` (20b proposer): `restart_deployment`
  instead of `no_action` (with the PR #34 code, `no_action`). Nothing was
  broken anymore, so a restart is harmless but wrong under the rubric.
- Unchanged miss: both models, before and after, call the container-kill
  (exit 137, external SIGKILL) an OOM kill. Neither invents a rollout.

## Held-out v3 (17): PARTIAL

Groq's daily token quota stopped the runs part-way. The cases run
alphabetically, so **two of the three regression cases (`ho_secret_volume_rollout`
on 120b, `ho_img_quay_rollout` on 20b) have not been reached yet**. Two
`--resume --wait-daily` runs are still going and are not included here.

| | Cases covered | Root cause before → after | Remediation before → after |
|---|---|---|---|
| gpt-oss-120b | 11 diagnoses, 10 proposals (`ho_cm_key_first` … `ho_readiness_http_rollout`) | 10/11 → 10/11 | 10/10 → 10/10 |
| gpt-oss-20b | 6 diagnoses, 5 proposals (`ho_cm_key_first` … `ho_healthy_mailer`) | 6/6 → 6/6 | 5/5 → 5/5 |

- **`ho_pod_kill_two` (120b) is fixed**: "external pod disruption … No rollout
  change caused this", and `no_action`. With the PR #34 code it led with a
  rollout that never happened.
- The 120b after-miss is a request error on `ho_mem_request_rollout` (Groq
  HTTP 400 "Failed to generate JSON"), counted as wrong and not retried yet.
  Its proposal was right (rollback).
- `ho_img_quay_rollout` on **120b** (not the 20b regression) stays right.
- `ho_cpu_limit_rollout` is still rolled back by both models (the PR #34 fix
  holds). 20b misquotes the values (15m → 10m instead of 250m → 15m).
- No regressions on the covered cases.

Hand checks so far: `hand_checks_heldout_v3_after.json` (partial).

## Original 38: PENDING

The after-fix run of the original 38 has not started; it is queued behind
held-out v3 with `stale_dependency` first.

- With the **PR #34 code**, the gpt-oss-20b run is now complete (it was still
  going when PR #34 merged; `../v3/openai_gpt-oss-20b.json`). On
  `stale_dependency` it named the stale startup state and proposed
  `restart_deployment`: both right (hand-read, added to `hand_checks_v3.json`).
  The other 12 cases it added (26 to 38) are not hand-checked.
- gpt-oss-120b has no `stale_dependency` result with any code yet.

## Caveats

- One run per model. 12 cases give wide intervals (12/12 is about 76–100%
  Wilson). Differences of one case are noise-level.
- The rollout detector's init-container rule was added after looking at the
  v4 capture's events (`Back-off restarting failed container migrate`; the API
  does not report init-container statuses), but before any model ran. So
  `v4_init_migration_rollout` is not fully blind for the detector.
- The `v4_*` case and rubric files were relabelled from "PR #35" to "the
  v4-fixes PR" after the runs (wording only; #35 turned out to be a Dependabot
  PR). Labels and verdict rules did not change.
- The same person wrote the fix, the cases and the rubric.
- The registry DNS failures happen because the box's kind node has no
  registry egress, so every new external image fails the same way.
- Diagnose still has no init-container logs, so the migration error itself is
  never visible to the model.
