"""Data shapes for safe actions: proposals, previews, verification and the audit log."""

from __future__ import annotations

from datetime import datetime
from enum import Enum
from typing import Any

from pydantic import BaseModel, Field


class ActionKind(str, Enum):
    RESTART_DEPLOYMENT = "restart_deployment"
    SCALE_DEPLOYMENT = "scale_deployment"
    ROLLBACK_DEPLOYMENT = "rollback_deployment"
    DELETE_POD = "delete_pod"
    # StatefulSets and DaemonSets. The action kind names the workload kind, so policy
    # can refuse e.g. a StatefulSet action aimed at a Deployment.
    ROLLBACK_STATEFULSET = "rollback_statefulset"
    RESTART_STATEFULSET = "restart_statefulset"
    SCALE_STATEFULSET = "scale_statefulset"
    ROLLBACK_DAEMONSET = "rollback_daemonset"
    RESTART_DAEMONSET = "restart_daemonset"


ALLOWED_KINDS = frozenset(k.value for k in ActionKind)


# Which workload kind each action works on, and the operation it performs.
WORKLOAD_KINDS = ("Deployment", "StatefulSet", "DaemonSet")
ACTION_WORKLOAD: dict[str, str] = {
    "restart_deployment": "Deployment",
    "scale_deployment": "Deployment",
    "rollback_deployment": "Deployment",
    "restart_statefulset": "StatefulSet",
    "scale_statefulset": "StatefulSet",
    "rollback_statefulset": "StatefulSet",
    "restart_daemonset": "DaemonSet",
    "rollback_daemonset": "DaemonSet",
}
ACTION_OP: dict[str, str] = {
    **{k: k.rsplit("_", 1)[0] for k in ACTION_WORKLOAD},
    "delete_pod": "delete_pod",
}
RESTART_KINDS = frozenset(k for k, op in ACTION_OP.items() if op == "restart")
SCALE_KINDS = frozenset(k for k, op in ACTION_OP.items() if op == "scale")
ROLLBACK_KINDS = frozenset(k for k, op in ACTION_OP.items() if op == "rollback")


class ActionStatus(str, Enum):
    PROPOSED = "proposed"  # passed policy and dry run; waiting for a human
    BLOCKED = "blocked"  # failed policy (or dry run); can never be approved
    REJECTED = "rejected"  # a human said no
    EXPIRED = "expired"  # too old to approve
    EXECUTING = "executing"
    VERIFYING = "verifying"
    RESOLVED = "resolved"
    NOT_RESOLVED = "not_resolved"
    FAILED = "failed"  # the API call itself failed


IN_FLIGHT = frozenset({ActionStatus.EXECUTING, ActionStatus.VERIFYING})
EXECUTED = frozenset({ActionStatus.VERIFYING, ActionStatus.RESOLVED, ActionStatus.NOT_RESOLVED})


class ActionRequest(BaseModel):
    """What the LLM asked for. `kind` is a plain string on purpose: it may be hallucinated."""

    kind: str
    params: dict[str, Any] = Field(default_factory=dict)
    rationale: str = ""


class Preview(BaseModel):
    dry_run_ok: bool = False
    dry_run_error: str | None = None
    before: dict[str, Any] = Field(default_factory=dict)
    after: dict[str, Any] = Field(default_factory=dict)
    diff: str = ""


class VerificationSample(BaseModel):
    t: float  # seconds since execution
    desired: int
    ready: int
    available: int
    updated: int
    unhealthy_pods: list[str] = Field(default_factory=list)
    healthy: bool


class Verification(BaseModel):
    started_at: datetime
    finished_at: datetime | None = None
    window_seconds: float
    stable_seconds: float
    resolved: bool | None = None
    time_to_recovery_seconds: float | None = None
    reason: str = ""
    samples: list[VerificationSample] = Field(default_factory=list)
    disruption_signals: list[str] = Field(default_factory=list)
    metric_anomalies: list[str] | None = None  # None when Prometheus/model unavailable


class ActionRecord(BaseModel):
    id: str
    created_at: datetime
    updated_at: datetime
    kind: str
    params: dict[str, Any] = Field(default_factory=dict)
    namespace: str = ""
    target: str = ""
    target_kind: str = ""
    workload: str = ""
    # Kind of the workload the action belongs to (Deployment, StatefulSet, DaemonSet).
    # Records written before this field existed are Deployments.
    workload_kind: str = "Deployment"
    incident_pod: str | None = None
    rationale: str = ""
    source: str = "llm"
    reverts_action_id: str | None = None
    status: ActionStatus
    violations: list[str] = Field(default_factory=list)
    preview: Preview | None = None
    decided_by: str | None = None
    decided_at: datetime | None = None
    decision_comment: str | None = None
    executed_at: datetime | None = None
    error: str | None = None
    verification: Verification | None = None
    revertible: bool = False
    revert_params: dict[str, Any] | None = None


class AuditEvent(BaseModel):
    id: int
    ts: datetime
    action_id: str | None
    event: str
    actor: str
    detail: dict[str, Any] = Field(default_factory=dict)


class ActionDetail(ActionRecord):
    timeline: list[AuditEvent] = Field(default_factory=list)


class ProposeResponse(BaseModel):
    actions: list[ActionRecord]
    note: str = ""
    kill_switch: bool = False


class DecisionBody(BaseModel):
    # Only used when approver authentication is switched off (ACTIONS_APPROVER_AUTH_REQUIRED=false).
    # With authentication on, the identity comes from the bearer token and this is ignored.
    actor: str | None = Field(default=None, max_length=80, description="Self-declared name (only without auth)")
    comment: str | None = Field(default=None, max_length=500)


class ActionsConfigOut(BaseModel):
    enabled: bool
    kill_switch: bool
    allowed_namespaces: list[str]
    denied_namespaces: list[str]
    allowed_actions: list[str]
    scale_min: int
    scale_max: int
    cooldown_seconds: int
    max_per_hour: int
    proposal_ttl_seconds: int
    verify_window_seconds: int
    approver_auth_required: bool = True
    approvers_configured: bool = False


class ActionsListResponse(BaseModel):
    actions: list[ActionRecord]
    count: int


class AuditResponse(BaseModel):
    events: list[AuditEvent]
    count: int


class LoginBody(BaseModel):
    username: str = Field(min_length=1, max_length=80)
    password: str = Field(min_length=1, max_length=256)


class LoginResponse(BaseModel):
    token: str
    token_type: str = "bearer"
    username: str
    expires_at: int  # unix seconds


class ApproverMe(BaseModel):
    username: str
    method: str
