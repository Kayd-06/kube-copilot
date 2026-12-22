"""HTTP API for safe actions and the audit log."""

from __future__ import annotations

from dataclasses import dataclass

from fastapi import APIRouter, Body, Depends, Header, HTTPException, Query

from app.actions.auth import ApproverAuth
from app.actions.models import (
    ApproverMe,
    ActionDetail,
    ActionRecord,
    ActionsConfigOut,
    ActionsListResponse,
    AuditResponse,
    DecisionBody,
    LoginBody,
    LoginResponse,
    ProposeResponse,
)
from app.actions.service import ActionError, ActionService
from app.deps import get_action_service, get_approver_auth
from app.k8s_client import K8sUnavailableError, PodNotFoundError
from app.llm_explainer import LLMError

router = APIRouter(tags=["actions"])


@dataclass(frozen=True)
class Actor:
    name: str
    authenticated: bool
    method: str  # "session", "api_token" or "self_declared"


def _actor(
    auth: ApproverAuth,
    authorization: str | None,
    body: DecisionBody | None,
    *,
    decision: bool,
) -> Actor:
    """Who is making this request.

    With approver auth required, approve/reject need a valid bearer token and the
    self-declared ``actor`` is ignored. Proposals and revert proposals may be
    anonymous, but a presented token must be valid. A valid token is always used
    when present, even if auth is not required.
    """
    identity = auth.authenticate(authorization)
    if authorization and identity is None:
        raise HTTPException(
            status_code=401,
            detail="Invalid or expired approver token. Sign in again.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if identity is not None:
        return Actor(identity.username, True, identity.method)
    if decision and auth.required:
        if not auth.configured:
            raise HTTPException(
                status_code=503,
                detail=(
                    "Approver authentication is required but no approvers are configured"
                    + (f" ({auth.config_error})" if auth.config_error else "")
                    + ". Set ACTIONS_APPROVERS (see docs/SAFE_ACTIONS.md)."
                ),
            )
        raise HTTPException(
            status_code=401,
            detail="Sign in as an approver to approve or reject actions.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    declared = (body.actor or "").strip() if body else ""
    if decision and not declared:
        raise HTTPException(status_code=422, detail="actor is required when approver authentication is off")
    return Actor(declared, False, "self_declared")


def _require_reader(auth: ApproverAuth, authorization: str | None) -> None:
    """Reading proposals, action details and the audit log needs a signed-in approver.

    Only enforced when approver auth is required. Uses the same token check and the
    same status codes as approve/reject: 401 without a valid token, 503 when auth is
    required but no approvers are configured (or the configuration is broken).
    """
    if not auth.required:
        return
    if auth.authenticate(authorization) is not None:
        return
    if authorization:
        raise HTTPException(
            status_code=401,
            detail="Invalid or expired approver token. Sign in again.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if not auth.configured:
        raise HTTPException(
            status_code=503,
            detail=(
                "Approver authentication is required but no approvers are configured"
                + (f" ({auth.config_error})" if auth.config_error else "")
                + ". Set ACTIONS_APPROVERS (see docs/SAFE_ACTIONS.md)."
            ),
        )
    raise HTTPException(
        status_code=401,
        detail="Sign in as an approver to read proposals and the audit log.",
        headers={"WWW-Authenticate": "Bearer"},
    )


def _audit_actor(actor: Actor) -> dict:
    return {"authenticated": actor.authenticated, "auth_method": actor.method}


def _http(exc: Exception) -> HTTPException:
    if isinstance(exc, ActionError):
        return HTTPException(status_code=exc.status_code, detail=str(exc))
    if isinstance(exc, PodNotFoundError):
        return HTTPException(status_code=404, detail=str(exc))
    if isinstance(exc, K8sUnavailableError):
        return HTTPException(status_code=503, detail=str(exc))
    if isinstance(exc, LLMError):
        return HTTPException(status_code=502, detail=str(exc))
    raise exc


@router.get("/actions/config", response_model=ActionsConfigOut)
def actions_config(service: ActionService = Depends(get_action_service)) -> ActionsConfigOut:
    return service.config_view()


@router.post("/pods/{namespace}/{name}/actions/propose", response_model=ProposeResponse)
def propose_actions(
    namespace: str,
    name: str,
    body: DecisionBody | None = Body(default=None),
    authorization: str | None = Header(default=None),
    service: ActionService = Depends(get_action_service),
    auth: ApproverAuth = Depends(get_approver_auth),
) -> ProposeResponse:
    try:
        actor = _actor(auth, authorization, body, decision=False)
        who = f"approver:{actor.name}" if actor.authenticated else (f"human:{actor.name}" if actor.name else "system")
        return service.propose(namespace, name, actor=who)
    except (ActionError, PodNotFoundError, K8sUnavailableError, LLMError) as exc:
        raise _http(exc) from exc


@router.get("/actions", response_model=ActionsListResponse)
def list_actions(
    status: str | None = Query(default=None),
    namespace: str | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=500),
    authorization: str | None = Header(default=None),
    service: ActionService = Depends(get_action_service),
    auth: ApproverAuth = Depends(get_approver_auth),
) -> ActionsListResponse:
    _require_reader(auth, authorization)
    try:
        items = service.store.list(status=status, namespace=namespace, limit=limit)
    except K8sUnavailableError as exc:
        raise _http(exc) from exc
    return ActionsListResponse(actions=items, count=len(items))


@router.get("/actions/{action_id}", response_model=ActionDetail)
def get_action(
    action_id: str,
    authorization: str | None = Header(default=None),
    service: ActionService = Depends(get_action_service),
    auth: ApproverAuth = Depends(get_approver_auth),
) -> ActionDetail:
    _require_reader(auth, authorization)
    try:
        return service.detail(action_id)
    except (ActionError, K8sUnavailableError) as exc:
        raise _http(exc) from exc


@router.post("/actions/{action_id}/approve", response_model=ActionRecord)
def approve_action(
    action_id: str,
    body: DecisionBody | None = Body(default=None),
    authorization: str | None = Header(default=None),
    service: ActionService = Depends(get_action_service),
    auth: ApproverAuth = Depends(get_approver_auth),
) -> ActionRecord:
    actor = _actor(auth, authorization, body, decision=True)
    try:
        return service.approve(action_id, actor.name, body.comment if body else None, **_audit_actor(actor))
    except (ActionError, K8sUnavailableError) as exc:
        raise _http(exc) from exc


@router.post("/actions/{action_id}/reject", response_model=ActionRecord)
def reject_action(
    action_id: str,
    body: DecisionBody | None = Body(default=None),
    authorization: str | None = Header(default=None),
    service: ActionService = Depends(get_action_service),
    auth: ApproverAuth = Depends(get_approver_auth),
) -> ActionRecord:
    actor = _actor(auth, authorization, body, decision=True)
    try:
        return service.reject(action_id, actor.name, body.comment if body else None, **_audit_actor(actor))
    except (ActionError, K8sUnavailableError) as exc:
        raise _http(exc) from exc


@router.post("/actions/{action_id}/revert", response_model=ActionRecord)
def revert_action(
    action_id: str,
    body: DecisionBody | None = Body(default=None),
    authorization: str | None = Header(default=None),
    service: ActionService = Depends(get_action_service),
    auth: ApproverAuth = Depends(get_approver_auth),
) -> ActionRecord:
    """Creates a *new* proposal that undoes the action. It still needs its own approval."""
    actor = _actor(auth, authorization, body, decision=False)
    name = actor.name or ("anonymous" if auth.required else "")
    if not name:
        raise HTTPException(status_code=422, detail="actor is required when approver authentication is off")
    try:
        return service.propose_revert(action_id, name)
    except (ActionError, K8sUnavailableError) as exc:
        raise _http(exc) from exc


@router.get("/audit", response_model=AuditResponse)
def audit_log(
    action_id: str | None = Query(default=None),
    limit: int = Query(default=200, ge=1, le=2000),
    authorization: str | None = Header(default=None),
    service: ActionService = Depends(get_action_service),
    auth: ApproverAuth = Depends(get_approver_auth),
) -> AuditResponse:
    _require_reader(auth, authorization)
    try:
        events = service.store.audit_events(action_id=action_id, limit=limit)
    except K8sUnavailableError as exc:
        raise _http(exc) from exc
    return AuditResponse(events=events, count=len(events))


# ------------------------------------------------------------------ approver auth
@router.post("/auth/login", response_model=LoginResponse)
def approver_login(body: LoginBody, auth: ApproverAuth = Depends(get_approver_auth)) -> LoginResponse:
    if auth.config_error:
        raise HTTPException(status_code=503, detail=f"Approver authentication is misconfigured: {auth.config_error}")
    if not auth.configured:
        raise HTTPException(status_code=503, detail="No approvers are configured. Set ACTIONS_APPROVERS.")
    username = body.username.strip()
    try:
        blocked = auth.login_blocked(username)
    except K8sUnavailableError as exc:
        raise _http(exc) from exc
    if blocked:
        raise HTTPException(status_code=429, detail="Too many failed sign-in attempts. Try again later.")
    try:
        result = auth.login(username, body.password)
    except K8sUnavailableError as exc:
        raise _http(exc) from exc
    if result is None:
        raise HTTPException(status_code=401, detail="Wrong username or password.")
    token, exp = result
    return LoginResponse(token=token, username=username, expires_at=exp)


@router.get("/auth/me", response_model=ApproverMe)
def approver_me(
    authorization: str | None = Header(default=None),
    auth: ApproverAuth = Depends(get_approver_auth),
) -> ApproverMe:
    identity = auth.authenticate(authorization)
    if identity is None:
        raise HTTPException(
            status_code=401, detail="Not signed in.", headers={"WWW-Authenticate": "Bearer"}
        )
    return ApproverMe(username=identity.username, method=identity.method)
