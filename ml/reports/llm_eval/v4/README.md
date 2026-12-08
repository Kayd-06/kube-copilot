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

## Held-out v3 (17): COMPLETE

Both after-runs finished (34/34 calls each).

| | 120b before | 120b after | 20b before | 20b after |
|---|---|---|---|---|
| Root cause, hand-checked | 16/17 | **17/17** | 17/17 | 16/17 |
| Remediation acceptable | 16/17 | **17/17** | 16/17 | **17/17** |
| Rollouts where rollback is right (7) | 6/7 | **7/7** | 6/7 | **7/7** |
| Traps: acceptable action, `no_action` (5) | 5/5 | 5/5 | 5/5 | 5/5 |
| Traps: rollback avoided (5) | 5/5 | 5/5 | 5/5 | 5/5 |
| Baseline: roll back whenever a previous revision exists | 12/17 | 12/17 | 12/17 | 12/17 |
| Request errors in the final report | 0 | 0 | 0 | 0 |

Reports: `heldout_v3/` (PR #34 code is `../heldout_v3/`). Hand checks:
`hand_checks_heldout_v3.json` (before) and `hand_checks_heldout_v3_after.json`
(after, now complete). Tables: `make eval-compare-v4`.

**All three PR #34 regressions are fixed:**

- `ho_secret_volume_rollout` (120b, remediation): `no_action` → `rollback_deployment`.
- `ho_img_quay_rollout` (20b, remediation): `no_action` → `rollback_deployment`.
- `ho_pod_kill_two` (120b, Diagnose): now "External pod disruption … No rollout
  change caused this", and `no_action`.

**New miss:** `ho_trap_node_cordoned` (20b Diagnose). The PR #34 code said the
node was "cordoned (unschedulable)". The root-cause field now hedges between
"nodeSelector/affinity/taints" and "resource requests exceed capacity" and never
says the node is cordoned or unschedulable, which the trap rubric lists as a
wrong family. Borderline: its summary does say the single node is unschedulable,
and the proposer still chose `no_action`. Counted wrong; under a lenient reading
it is right.

Minor: 20b misquotes the CPU limit on `ho_cpu_limit_rollout` (10m; it was
250m → 15m), counted right because the cause (the rollout's lowered CPU limit)
is right. Both models still describe the registry failure as a DNS failure
(no registry egress on the box's kind node), same convention as before.

## Original 38: 120b complete, 20b PENDING (75/76 calls)

| | 120b before | 120b after | 20b before | 20b after |
|---|---|---|---|---|
| Root cause, hand-checked | 30/30 covered (30 of 38 ran) | **38/38** | 38/38 | 36/38 |
| Remediation acceptable | n/a (no proposer calls ran) | 37/38 | 37/38 | 37/37 so far |
| Rollouts where rollback is right (11) | n/a | 11/11 | 10/11 | 11/11 |
| Traps: acceptable action, `no_action` (4) | n/a | 4/4 | 4/4 | 4/4 |
| Traps: rollback avoided (4) | n/a | 4/4 | 4/4 | 4/4 |
| Baseline: roll back whenever a previous revision exists | 33/38 | 33/38 | 33/38 | 33/38 |

Reports: `cases_v3/` (PR #34 code is `../v3/`). Hand checks:
`ml/data/llm_eval/hand_checks_v4.json` (after, both models) and
`hand_checks_v3.json` (before; the 12 missing 20b verdicts were added here from
the completed PR #34 20b run, all right, so 20b before is 38/38 hand-checked).

- **gpt-oss-120b before is partial**: the PR #34 120b run stopped in Diagnose
  after 30 of 76 calls, so it has no proposer numbers and 8 diagnoses are
  missing. Its 30/30 is on the cases it covered.
- **gpt-oss-20b after is pending**: 75 of 76 calls are saved (38 diagnoses and
  37 proposals). The last call, `propose svc_port_mismatch`, is waiting for
  Groq's daily quota. Its diagnosis is right. So the "37/37 so far" could end
  as 38/38 or 37/38.
- **120b after**: root cause 38/38. The one remediation miss is
  `init_migration_first`: `delete_pod` where `no_action` is expected (a fresh
  pod hits the same failing migration).
- **`stale_dependency`**: both models right on both tasks. Diagnose names the
  stale startup state (the upstream recovered after the pod started) and the
  proposer chose `restart_deployment`. This is 120b's first result on this case
  with any code.
- **Regression cases** (`pod_kill_after_rollout`, `pod_kill_single`,
  `pod_kill_repeated`, `healthy_noisy_logs`): both models right on Diagnose and
  on the proposer (`no_action`) in the after-run. `cm_edited_after_rollout`:
  120b right (borderline, see below); 20b counted wrong (below).
- **New 20b Diagnose misses vs the PR #34 code:**
  - `config_loglevel_first`: blames the image/command ("busybox does not
    provide the notifier binary") instead of the invalid `LOG_LEVEL=verbose`.
    The proposer still chose `no_action` for the right reason.
  - `cm_edited_after_rollout`: the root-cause field names the invalid
    `LOG_LEVEL`, but the summary says it was "introduced in the latest
    rollout"; the rollout was healthy and the ConfigMap was edited afterwards.
    Borderline; counted wrong. The proposer chose `no_action`.
- 20b remediation: the PR #34 miss `img_private_rollout` (`no_action`) is now
  `rollback_deployment`.

## Retried calls (disclosure)

Three 120b calls failed on their first attempt and were retried later with
`--resume`. The runner drops saved error records on resume, so the retried
answer replaced the error in the live report. The original error records are
kept outside the repo in
`/workspace/kc-eval-v4-notes/backup_resume_20261208/`. The logs
(`/workspace/kc-eval-v4-notes/logs/`) show no other failed calls.

| Call | First attempt | Retry |
|---|---|---|
| 120b held-out v3, `ho_mem_request_rollout` Diagnose | Groq 400 "Failed to generate JSON" | ok: rollout's memory request → Unschedulable (right) |
| 120b original 38, `pod_kill_repeated` Diagnose | request timed out | ok: external pod disruption (right) |
| 120b original 38, `cm_edited_after_rollout` Diagnose | Groq 400 "Failed to generate JSON" | ok: invalid `LOG_LEVEL` (right, borderline hedge in its fix text) |

So each of these is a second attempt at the same prompt. If the first errors
had been counted as wrong (as the earlier partial report did), 120b held-out v3
root cause would be 16/17 and 120b original 38 root cause 36/38. No 20b call
errored.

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
