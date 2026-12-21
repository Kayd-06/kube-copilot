# Safe actions: human-in-the-loop remediation

Kube Copilot can propose a fix for an incident and run it after a person approves it. The LLM only ever *proposes*: policy is enforced in Python, every change is dry-run on the API server first, and nothing touches the cluster until someone presses **Approve**.

The feature is **off by default**. With `ACTIONS_ENABLED=false` (Helm `actions.enabled=false`) the API stays read-only, the chart creates no write RBAC, and the propose/approve endpoints return 403.

## Flow

```mermaid
sequenceDiagram
  participant U as Operator (UI)
  participant API as FastAPI
  participant LLM as LLM (tool calling)
  participant P as Policy (code)
  participant K as Kubernetes API
  participant DB as SQLite audit log

  U->>API: POST /pods/{ns}/{pod}/actions/propose
  API->>P: namespace allowed? (denied ones never reach the LLM)
  API->>K: pod, events, logs, owning Deployment + previous revision
  API->>LLM: evidence + 4 allowed tools + no_action
  LLM-->>API: tool calls
  API->>P: allowlist, params, bounds, scope, live target checks
  API->>K: server-side dry run (dryRun=All)
  API->>DB: proposed / policy_blocked
  API-->>U: proposal card with diff
  U->>API: POST /actions/{id}/approve
  API->>P: kill switch, TTL, in-flight lock, cooldown, hourly cap, policy re-check on fresh state
  API->>K: execute
  API->>DB: approved, executed
  loop every 5s for up to 180s
    API->>K: Deployment status + pod health + restarts
  end
  API->>DB: verified_resolved / verified_not_resolved
```

## The allowed actions

| Tool | What it does | Kubernetes call | Revert offered |
|---|---|---|---|
| `rollback_deployment` | Put the previous ReplicaSet's pod template back (`kubectl rollout undo`) | JSON patch `replace /spec/template` on the Deployment | Yes: roll back again |
| `restart_deployment` | Rolling restart (`kubectl rollout restart`) | patch `spec.template.metadata.annotations["kubectl.kubernetes.io/restartedAt"]` | No (nothing to undo) |
| `scale_deployment` | Set replicas within `[ACTIONS_SCALE_MIN, ACTIONS_SCALE_MAX]` | patch `deployments/scale` | Yes: scale back to the old count |
| `delete_pod` | Delete one crashlooping pod so its controller recreates it | delete pod | No |
| `rollback_statefulset` | Put the pod template of the previous ControllerRevision back (`kubectl rollout undo statefulset/...`) | JSON patch `replace /spec/template` on the StatefulSet | Yes: roll back again |
| `restart_statefulset` | Rolling restart (`kubectl rollout restart statefulset/...`) | patch `spec.template.metadata.annotations["kubectl.kubernetes.io/restartedAt"]` | No |
| `scale_statefulset` | Set replicas within `[ACTIONS_SCALE_MIN, ACTIONS_SCALE_MAX]` | patch `statefulsets/scale` | Yes: scale back to the old count |
| `rollback_daemonset` | Put the pod template of the previous ControllerRevision back (`kubectl rollout undo daemonset/...`) | JSON patch `replace /spec/template` on the DaemonSet | Yes: roll back again |
| `restart_daemonset` | Rolling restart (`kubectl rollout restart daemonset/...`) | patch `spec.template.metadata.annotations["kubectl.kubernetes.io/restartedAt"]` | No |

## Workload kinds

Safe actions work on Deployments, StatefulSets and DaemonSets (and their pods).

| Workload | Rollback | Rolling restart | Scale (bounded) | Delete crashlooping pod |
|---|---|---|---|---|
| Deployment | `rollback_deployment` | `restart_deployment` | `scale_deployment` | `delete_pod` |
| StatefulSet | `rollback_statefulset` | `restart_statefulset` | `scale_statefulset` | `delete_pod` |
| DaemonSet | `rollback_daemonset` | `restart_daemonset` | never: a DaemonSet runs one pod per node and has no replica count | `delete_pod` |

- The backend finds the incident pod's owner: ReplicaSet -> Deployment, or the StatefulSet/DaemonSet directly. The LLM is offered only the tools for that kind (plus `delete_pod` and `no_action`), so the Deployment tools and prompt are unchanged for Deployment incidents. For StatefulSet/DaemonSet incidents the prompt gets the same owning-workload section, rollout diff (previous -> current ControllerRevision) and rollout assessment.
- Each action names its workload kind, so an action aimed at the wrong kind (for example `restart_deployment` on a StatefulSet pod) is blocked with a message naming the right tools. The target must still be the incident's own workload.
- Rollback reads the ControllerRevisions owned by the StatefulSet/DaemonSet, takes the one `status.updateRevision` points at as current, and restores the template of the highest older revision. With no older revision, rollback is blocked.
- Restart and rollback are blocked when the StatefulSet/DaemonSet uses `updateStrategy: OnDelete` (the template changes but no pod is replaced until someone deletes it) and when a StatefulSet has `rollingUpdate.partition` above 0 (only pods at or above the partition would be updated). Scaling a StatefulSet is still allowed in both cases.
- Verification reads the workload's own status: StatefulSet `replicas/ready/available/updatedReplicas`, DaemonSet `desiredNumberScheduled`, `numberReady`, `numberAvailable`, `updatedNumberScheduled`.
- Records carry `workload_kind`. Records written before this change are treated as Deployments. Cooldowns and the one-in-flight lock are per namespace + workload kind + name.

A revert is never executed directly. It creates a new proposal that goes through the same policy, dry run and approval.

Anything else the model asks for (`kubectl_exec`, `delete_namespace`, `cordon_node`, a misspelled tool, unparseable arguments) is recorded as **blocked** with the reason, and can never be approved.

## Guardrails (all enforced in code: `backend/app/actions/policy.py`, `service.py`)

- **Off by default** and a **global kill switch** (`ACTIONS_KILL_SWITCH=true`): proposals still work, approvals return 423 and nothing runs.
- **Namespace allow list** (`ACTIONS_ALLOWED_NAMESPACES`, default `copilot-demo`) and **deny list** (`ACTIONS_DENIED_NAMESPACES`, default `kube-system,kube-public,kube-node-lease,chaos-mesh,observability,kube-copilot`). The deny list wins, and `kube-system` is refused in code even if someone removes it from the list. For a denied namespace the LLM is not even called.
- **Scope**: an action may only target the incident pod or the workload (Deployment, StatefulSet or DaemonSet) that owns it, in the incident namespace, and must be an action for that workload kind. A hallucinated or different target is blocked.
- **Strict parameters**: exact parameter set per tool, Kubernetes name validation, integer replicas inside the bounds, scaling to the current count is a no-op and refused.
- **Live target checks**: the workload must exist; rollback needs a previous revision (ReplicaSet or ControllerRevision); `delete_pod` needs a crashlooping pod controlled by a ReplicaSet owned by a Deployment, or by a StatefulSet or DaemonSet. Pods of Jobs or bare pods are refused.
- **Server-side dry run** (`dryRun=All`) for every proposal, with a before/after diff in the UI. If the API server would refuse it, the proposal is blocked.
- **Explicit human approval by a signed-in approver** (see [Approver authentication](#approver-authentication)); reject is recorded too. The audit log stores the authenticated account.
- **Policy re-check at approval** against fresh cluster state (for example, a pod that recovered on its own can no longer be deleted).
- **Proposal TTL** (`ACTIONS_PROPOSAL_TTL_SECONDS`, 900): old proposals expire.
- **One action in flight per workload**, a **per-workload cooldown** (`ACTIONS_COOLDOWN_SECONDS`, 120) and an **hourly cap** (`ACTIONS_MAX_PER_HOUR`, 10).
- **Least-privilege RBAC** in Helm: only when `actions.enabled=true`, one `Role` per namespace in `actions.namespaces` (no ClusterRole) with `patch deployments`, `get/patch deployments/scale`, `delete pods`, plus `get/patch statefulsets,daemonsets`, `get/patch statefulsets/scale` and `get/list controllerrevisions` for StatefulSet/DaemonSet actions and their rollback history. The chart refuses to render with `kube-system` or another denied namespace, with no namespaces, or with more than one backend replica unless `actions.sharedState.enabled=true` (see [Multiple backend replicas](#multiple-backend-replicas)).

## Multiple backend replicas

By default (`ACTIONS_STORE_BACKEND=sqlite`) action records and the audit log live in a SQLite file in the backend pod, and the decision lock is a lock inside the process. That is why more than one backend replica needs shared state.

**Shared mode** (`ACTIONS_STORE_BACKEND=kubernetes`, Helm `actions.sharedState.enabled=true`) keeps everything the replicas must agree on in the Kubernetes API, in the backend's own namespace (`POD_NAMESPACE`, or `ACTIONS_COORDINATION_NAMESPACE`):

| What | Where | Why it is safe across replicas |
|---|---|---|
| Action records | one ConfigMap per action (`<prefix>-actions-record-<id>`) | every replica reads and writes the same objects; updates use `resourceVersion`, so a stale write is refused and retried |
| Audit log | one ConfigMap per event (`<prefix>-actions-audit-<n>`) plus a counter ConfigMap | event numbers come from the counter, incremented with compare-and-swap, so ids are unique and ordered |
| Decision lock | one Lease (`<prefix>-actions-lock`) | approve and reject take the Lease before reading the action, checking in-flight/cooldown/hourly cap and marking it executing; only one replica holds it at a time |
| Failed sign-in counts | one ConfigMap (`<prefix>-actions-login-failures`) | updated with compare-and-swap, so failures on different replicas add up |

A SQLite file on a shared ReadWriteMany volume was not chosen: SQLite's file locking is not reliable on network filesystems. The Kubernetes API gives consistent reads and compare-and-swap writes without another service.

- The Lease expires `ACTIONS_LOCK_TTL_SECONDS` (60) after it was taken, so a replica that crashes while deciding stops blocking others. A decision takes well under a second. If the lock cannot be taken within `ACTIONS_LOCK_WAIT_SECONDS` (20), the request returns 409 and nothing runs.
- Verification runs on the replica that executed the action and writes its samples to the shared store, so any replica can show the result.
- **Sessions**: every replica must sign tokens with the same `ACTIONS_AUTH_SECRET`. In shared mode the backend refuses sign-in and approvals (503) if it is not set, instead of giving each replica its own random secret. The chart generates one and keeps it across upgrades when none is configured.
- **Helm**: `backend.replicaCount > 1` with `actions.enabled=true` is allowed only with `actions.sharedState.enabled=true`. Shared mode adds one Role in the release namespace with `get/list/create/update` on ConfigMaps and Leases, and no delete. It cannot be combined with `actions.audit.persistence` (a ReadWriteOnce volume).
- **Limits**: each proposal, decision and audit event is a ConfigMap, so the namespace accumulates objects (they are not deleted automatically). Listing actions or the audit log reads all of them. If the replica that executed an action dies during verification, the action stays `verifying`/`executing` and blocks that workload until someone intervenes, as with one replica.

## Approver authentication

Approving or rejecting a proposal requires a signed-in approver, and the audit log records that account, not a name typed into the UI. This is on by default (`ACTIONS_APPROVER_AUTH_REQUIRED=true`).

**Accounts.** Approvers are configured as a JSON list in `ACTIONS_APPROVERS`, or in a file named by `ACTIONS_APPROVERS_FILE` (for example a mounted Secret). Only hashes are stored:

```json
[
  {"username": "alice", "password_hash": "pbkdf2_sha256$600000$..."},
  {"username": "e2e-bot", "token_hash": "sha256$..."}
]
```

- `password_hash` is PBKDF2-HMAC-SHA256 with a random salt. Create one with `cd backend && python -m app.actions.auth_cli hash-password` (it prompts, so the password is not echoed).
- `token_hash` is the SHA-256 of a random API token, for scripts. `python -m app.actions.auth_cli new-token e2e-bot` prints the token once and the JSON entry to configure. Send the token as `Authorization: Bearer <token>`.
- A plaintext `password` or `token` field is refused as a configuration error.

**Sign-in.** `POST /auth/login` with `{"username": ..., "password": ...}` checks the password and returns a bearer token: `kca1.<payload>.<HMAC-SHA256 signature>`, valid for `ACTIONS_AUTH_TOKEN_TTL_SECONDS` (8 hours). The dashboard keeps it in `sessionStorage` and sends it as `Authorization: Bearer <token>` on approve, reject, propose and revert, and when reading action details, proposals and the audit log. `GET /auth/me` returns the identity behind a token. After `ACTIONS_AUTH_MAX_LOGIN_FAILURES` (5) failed sign-ins for a username within `ACTIONS_AUTH_LOGIN_WINDOW_SECONDS` (300), further attempts for that username get 429 until the window passes.

**Signing secret.** `ACTIONS_AUTH_SECRET` signs session tokens (`python -m app.actions.auth_cli new-secret`). If it is empty, the backend generates a random secret at startup: that works for one backend, but sessions end when it restarts. Set it when you run more than one backend replica. Changing it or removing an approver invalidates that approver's sessions.

**Enforcement.**

| Request | Result |
|---|---|
| approve / reject, no token | 401, nothing runs |
| approve / reject, invalid, expired or tampered token | 401 |
| approve / reject, no approvers configured or bad config | 503 (fails closed) |
| approve / reject, valid token | runs; `decided_by` is the account, audit actor is `approver:<username>` with `authenticated: true` and `auth_method` (`session` or `api_token`) |
| propose / revert proposal | no sign-in needed (they only create proposals); a signed-in caller is recorded as `approver:<username>`, and an invalid token is refused with 401 |
| `GET /actions`, `GET /actions/{id}`, `GET /audit`, no token | 401 |
| same reads, invalid, expired or tampered token | 401 |
| same reads, no approvers configured or bad config | 503 (fails closed) |
| same reads, valid session or API token | 200 |
| same reads, `ACTIONS_APPROVER_AUTH_REQUIRED=false` | open, as before |

A self-declared `actor` in the body is ignored whenever a token is sent, and is never accepted for approve/reject while auth is required.

**Switching it off.** `ACTIONS_APPROVER_AUTH_REQUIRED=false` (Helm `actions.approverAuth.required=false`) restores the old behaviour: approve/reject take a self-declared `actor` name, recorded as `human:<name>` with `authenticated: false`. Anyone who can reach the API can then approve under any name, so use it only for local demos. The dashboard shows the old name field only in this mode.

**Helm.** Set `actions.approverAuth.existingSecret` to a Secret with keys `ACTIONS_APPROVERS` and optionally `ACTIONS_AUTH_SECRET` (preferred), or put the JSON inline in `actions.approverAuth.approvers` (and `signingSecret`), which the chart stores in its own Secret. The backend reads both keys as optional, so a missing key leaves approvals failing closed with 503 rather than stopping the pod.

**Limits.** There are no roles: every configured approver can approve any proposal. Sessions cannot be revoked one by one before they expire; remove the approver or change the signing secret. Failed-login counters are per backend process, except in shared mode, where they are kept in a ConfigMap shared by all replicas.

## Verification

After execution the backend polls the workload every `ACTIONS_VERIFY_INTERVAL_SECONDS` (5) for up to `ACTIONS_VERIFY_WINDOW_SECONDS` (180). A sample is healthy when the controller has observed the new generation, `updated == ready == available == desired`, no pod of the workload is in a bad state (CrashLoopBackOff, ImagePullBackOff, ...) and no container restarted since the last sample. **Resolved** means healthy for `ACTIONS_VERIFY_STABLE_SECONDS` (20) in a row, with no new disruption signals from the lifecycle detector for that workload during the stable period (signals a rollout produces by design, such as pod replacements and `Killing`/`SuccessfulCreate`, are ignored). Time to recovery is measured from execution to the first sample of that stable streak, so its resolution is the poll interval.

The Isolation Forest verdict for the workload's pods is attached as `metric_anomalies`, but it is informational and does not decide the outcome: its 3-minute window still contains pre-fix data right after a fix.

## Audit log

Every step is appended to SQLite (`ACTIONS_AUDIT_PATH`, default `backend/data/actions.sqlite`; `/data/actions.sqlite` in Helm, on an emptyDir unless `actions.audit.persistence.enabled=true`): `proposal_requested`, `proposal_refused`, `proposed`, `policy_blocked`, `no_action_proposed`, `approved`, `rejected`, `kill_switch_blocked`, `rate_limited`, `expired`, `policy_blocked_at_approval`, `executed`, `execution_failed`, `verification_started`, `verified_resolved`, `verified_not_resolved`, `revert_requested`.

Exposed via `GET /audit` and `GET /actions/{id}` (with its timeline), and the `/audit` page in the dashboard.

## API

| Method | Path | Notes |
|---|---|---|
| GET | `/actions/config` | enabled, kill switch, namespaces, bounds |
| POST | `/pods/{ns}/{pod}/actions/propose` | body `{"actor": "name"}` optional; 403 when disabled |
| GET | `/actions` | `?status=&namespace=&limit=`; signed-in approver required |
| GET | `/actions/{id}` | record + timeline; signed-in approver required |
| POST | `/auth/login` | body `{"username": "...", "password": "..."}`; returns a bearer token; 401 wrong credentials, 429 too many failures, 503 no approvers configured |
| GET | `/auth/me` | the approver behind the bearer token; 401 if not signed in |
| POST | `/actions/{id}/approve` | `Authorization: Bearer <token>`; optional body `{"comment": "..."}`; 401 not signed in, 503 no approvers configured, 409 not proposed / blocked / in flight / expired, 423 kill switch, 429 cooldown or cap |
| POST | `/actions/{id}/reject` | `Authorization: Bearer <token>`; optional body `{"comment": "..."}`; 401 not signed in |
| POST | `/actions/{id}/revert` | creates a new revert proposal |
| GET | `/audit` | `?action_id=&limit=`; signed-in approver required |

## Known limits

- Approver authentication uses configured local accounts, not SSO/OIDC.
- Anyone who can reach the API can still create a proposal (`POST /pods/{ns}/{name}/actions/propose`) and see the proposals in that response, including the dry-run diff. Listing earlier proposals, reading action details and the audit log need a signed-in approver.
- StatefulSets and DaemonSets with `updateStrategy: OnDelete`, and partitioned StatefulSets, cannot be restarted or rolled back by Kube Copilot (blocked with the reason).
- The StatefulSet/DaemonSet paths are covered by unit tests with mocked Kubernetes clients and the Helm render; they have not been measured end to end on a live cluster the way the Deployment scenarios were.
- By default the lock and audit log are per backend pod, so the chart allows one backend replica when actions are on unless shared mode is enabled ([Multiple backend replicas](#multiple-backend-replicas)).
- Verification proves the Deployment converged and stayed healthy for 20 s. It does not prove the application is correct for users.
- Measured results on kind: [reports/safe_actions_e2e.md](reports/safe_actions_e2e.md).
