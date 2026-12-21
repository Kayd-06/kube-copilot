"""Approver authentication: approve/reject need a signed-in approver."""

from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

from app.actions.auth import ApproverAuth, hash_api_token, hash_password, parse_approvers
from app.actions.service import ActionService
from app.actions.store import ActionStore
from app.config import Settings
from app.deps import get_action_service, get_approver_auth
from app.main import app
from tests.conftest import FakeK8s
from tests.test_actions_api import DEP, NS, POD, FakeCluster, FakeProposer, call

ALICE_PW = "alice-test-password"
BOB_TOKEN = "bob-test-api-token-0123456789"
# Low iteration count keeps the tests fast; the format records the count.
APPROVERS = json.dumps([
    {"username": "alice", "password_hash": hash_password(ALICE_PW, iterations=1000)},
    {"username": "bob", "token_hash": hash_api_token(BOB_TOKEN)},
])


class Clock:
    def __init__(self):
        self.t = 1_800_000_000.0

    def __call__(self):
        return self.t


@pytest.fixture
def make(monkeypatch, sample_pod, sample_events, sample_logs):
    monkeypatch.setattr("app.k8s_client.to_pod_summary", lambda pod: pod)
    pod = sample_pod.model_copy(update={"name": POD, "namespace": NS})

    def _make(calls=None, **overrides):
        overrides.setdefault("actions_enabled", True)
        overrides.setdefault("actions_approvers", APPROVERS)
        overrides.setdefault("actions_auth_secret", "unit-test-signing-secret")
        settings = Settings(
            actions_allowed_namespaces=NS, actions_verify_window_seconds=30,
            actions_verify_interval_seconds=5, actions_verify_stable_seconds=10, **overrides,
        )
        clock = {"t": 0.0}
        cluster = FakeCluster()
        service = ActionService(
            settings=settings, cluster=cluster,
            proposer=FakeProposer(calls or [call("restart_deployment", namespace=NS, name=DEP, reason="x")]),
            store=ActionStore(":memory:"),
            k8s=FakeK8s(evidence={(NS, POD): (pod, sample_events, sample_logs)}),
            sleep=lambda s: clock.__setitem__("t", clock["t"] + s), monotonic=lambda: clock["t"],
            verify_in_background=False,
        )
        auth_clock = Clock()
        auth = ApproverAuth(settings, clock=auth_clock)
        app.dependency_overrides[get_action_service] = lambda: service
        app.dependency_overrides[get_approver_auth] = lambda: auth
        return TestClient(app), service, cluster, auth_clock

    yield _make
    app.dependency_overrides.clear()


def propose(client):
    r = client.post(f"/pods/{NS}/{POD}/actions/propose")
    assert r.status_code == 200, r.text
    return r.json()["actions"][0]


def login(client, username="alice", password=ALICE_PW):
    r = client.post("/auth/login", json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


def executed(cluster):
    return [a for a in cluster.applied if not a[2]]


def audit(client, headers=None):
    # Reading the audit log needs a signed-in approver (see test_read_auth.py).
    return client.get("/audit", headers=login(client) if headers is None else headers).json()["events"]


def test_config_reports_auth(make):
    client, *_ = make()
    cfg = client.get("/actions/config").json()
    assert cfg["approver_auth_required"] is True and cfg["approvers_configured"] is True


def test_login_returns_token_and_me(make):
    client, *_ = make()
    r = client.post("/auth/login", json={"username": "alice", "password": ALICE_PW})
    body = r.json()
    assert body["token_type"] == "bearer" and body["username"] == "alice" and body["token"].startswith("kca1.")
    me = client.get("/auth/me", headers={"Authorization": f"Bearer {body['token']}"})
    assert me.status_code == 200 and me.json() == {"username": "alice", "method": "session"}


def test_login_wrong_password_or_unknown_user(make):
    client, *_ = make()
    assert client.post("/auth/login", json={"username": "alice", "password": "nope"}).status_code == 401
    assert client.post("/auth/login", json={"username": "mallory", "password": ALICE_PW}).status_code == 401
    # bob has only an API token, so password login is refused
    assert client.post("/auth/login", json={"username": "bob", "password": ALICE_PW}).status_code == 401
    assert client.get("/auth/me").status_code == 401


def test_login_throttled_after_repeated_failures(make):
    client, *_ = make(actions_auth_max_login_failures=3)
    for _ in range(3):
        assert client.post("/auth/login", json={"username": "alice", "password": "nope"}).status_code == 401
    r = client.post("/auth/login", json={"username": "alice", "password": ALICE_PW})
    assert r.status_code == 429


def test_approve_without_sign_in_is_401_and_nothing_runs(make):
    client, _, cluster, _ = make()
    action = propose(client)
    r = client.post(f"/actions/{action['id']}/approve", json={"actor": "alice"})
    assert r.status_code == 401 and r.headers.get("www-authenticate") == "Bearer"
    assert client.post(f"/actions/{action['id']}/reject", json={"actor": "alice"}).status_code == 401
    assert client.post(f"/actions/{action['id']}/approve").status_code == 401
    assert executed(cluster) == []
    assert client.get(f"/actions/{action['id']}", headers=login(client)).json()["status"] == "proposed"


def test_approve_records_authenticated_identity_not_typed_name(make):
    client, _, cluster, _ = make()
    action = propose(client)
    headers = login(client)
    r = client.post(f"/actions/{action['id']}/approve", json={"actor": "someone-else", "comment": "go"}, headers=headers)
    assert r.status_code == 200, r.text
    assert r.json()["decided_by"] == "alice"
    assert len(executed(cluster)) == 1
    approved = [e for e in audit(client) if e["event"] == "approved"]
    assert approved[0]["actor"] == "approver:alice"
    assert approved[0]["detail"]["authenticated"] is True
    assert approved[0]["detail"]["auth_method"] == "session"
    assert "someone-else" not in json.dumps(audit(client))


def test_reject_records_authenticated_identity(make):
    client, _, cluster, _ = make()
    action = propose(client)
    r = client.post(f"/actions/{action['id']}/reject", json={"actor": "mallory"}, headers=login(client))
    assert r.status_code == 200 and r.json()["status"] == "rejected" and r.json()["decided_by"] == "alice"
    rejected = [e for e in audit(client) if e["event"] == "rejected"]
    assert rejected[0]["actor"] == "approver:alice" and rejected[0]["detail"]["authenticated"] is True
    assert executed(cluster) == []


def test_api_token_can_approve(make):
    client, *_ = make()
    action = propose(client)
    headers = {"Authorization": f"Bearer {BOB_TOKEN}"}
    assert client.get("/auth/me", headers=headers).json() == {"username": "bob", "method": "api_token"}
    r = client.post(f"/actions/{action['id']}/approve", headers=headers)
    assert r.status_code == 200 and r.json()["decided_by"] == "bob"
    approved = [e for e in audit(client) if e["event"] == "approved"]
    assert approved[0]["actor"] == "approver:bob" and approved[0]["detail"]["auth_method"] == "api_token"


def test_tampered_or_garbage_token_is_401(make):
    client, _, cluster, _ = make()
    action = propose(client)
    token = login(client)["Authorization"].split()[1]
    prefix, body, sig = token.split(".")
    forged_body = body[:-2] + ("AA" if not body.endswith("AA") else "BB")
    for bad in [f"{prefix}.{forged_body}.{sig}", f"{prefix}.{body}.{sig[:-2]}xx", "garbage", "not-a-real-api-token"]:
        r = client.post(f"/actions/{action['id']}/approve", headers={"Authorization": f"Bearer {bad}"})
        assert r.status_code == 401, bad
    assert executed(cluster) == []


def test_token_signed_with_other_secret_is_401(make):
    client, _, _, _ = make()
    action = propose(client)
    other = ApproverAuth(Settings(actions_approvers=APPROVERS, actions_auth_secret="a-different-secret"))
    token, _ = other.issue_token("alice")
    r = client.post(f"/actions/{action['id']}/approve", headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 401


def test_expired_token_is_401(make):
    client, _, cluster, clock = make(actions_auth_token_ttl_seconds=60)
    action = propose(client)
    headers = login(client)
    clock.t += 61
    assert client.post(f"/actions/{action['id']}/approve", headers=headers).status_code == 401
    assert client.get("/auth/me", headers=headers).status_code == 401
    assert executed(cluster) == []


def test_token_of_removed_approver_is_401(make):
    client, service, _, _ = make()
    action = propose(client)
    headers = login(client)
    only_bob = ApproverAuth(Settings(
        actions_approvers=json.dumps([{"username": "bob", "token_hash": hash_api_token(BOB_TOKEN)}]),
        actions_auth_secret="unit-test-signing-secret",
    ))
    app.dependency_overrides[get_approver_auth] = lambda: only_bob
    assert client.post(f"/actions/{action['id']}/approve", headers=headers).status_code == 401


def test_no_approvers_configured_fails_closed(make):
    client, _, cluster, _ = make(actions_approvers="")
    action = propose(client)
    cfg = client.get("/actions/config").json()
    assert cfg["approver_auth_required"] is True and cfg["approvers_configured"] is False
    r = client.post(f"/actions/{action['id']}/approve", json={"actor": "alice"})
    assert r.status_code == 503 and "no approvers are configured" in r.json()["detail"]
    assert client.post("/auth/login", json={"username": "alice", "password": ALICE_PW}).status_code == 503
    assert executed(cluster) == []


def test_bad_approver_config_fails_closed(make):
    client, _, cluster, _ = make(actions_approvers='[{"username": "alice", "password": "plaintext"}]')
    action = propose(client)
    r = client.post(f"/actions/{action['id']}/approve", json={"actor": "alice"})
    assert r.status_code == 503
    assert executed(cluster) == []


def test_auth_off_keeps_self_declared_name(make):
    client, _, _, _ = make(actions_approver_auth_required=False, actions_approvers="")
    assert client.get("/actions/config").json()["approver_auth_required"] is False
    action = propose(client)
    assert client.post(f"/actions/{action['id']}/approve", json={}).status_code == 422
    r = client.post(f"/actions/{action['id']}/approve", json={"actor": "typed-name"})
    assert r.status_code == 200 and r.json()["decided_by"] == "typed-name"
    approved = [e for e in audit(client, {}) if e["event"] == "approved"]
    assert approved[0]["actor"] == "human:typed-name" and approved[0]["detail"]["authenticated"] is False


def test_propose_with_signed_in_approver_is_attributed(make):
    client, *_ = make()
    r = client.post(f"/pods/{NS}/{POD}/actions/propose", headers=login(client))
    assert r.status_code == 200
    requested = [e for e in audit(client) if e["event"] == "proposal_requested"]
    assert requested[0]["actor"] == "approver:alice"
    assert client.post(f"/pods/{NS}/{POD}/actions/propose", headers={"Authorization": "Bearer junk"}).status_code == 401


def test_password_and_token_hash_helpers():
    h = hash_password("pw", iterations=1000)
    assert h.startswith("pbkdf2_sha256$1000$") and "pw" not in h.split("$")[2:]
    from app.actions.auth import verify_password

    assert verify_password("pw", h) and not verify_password("pW", h)
    assert not verify_password("pw", "garbage")
    approvers = parse_approvers(APPROVERS)
    assert set(approvers) == {"alice", "bob"}
    with pytest.raises(ValueError):
        parse_approvers('[{"username": "a b", "password_hash": "pbkdf2_sha256$1$a$b"}]')
    with pytest.raises(ValueError):
        parse_approvers(APPROVERS[:-1] + "," + APPROVERS[1:])  # duplicate usernames
