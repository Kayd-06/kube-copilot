"""Reading proposals, action details and the audit log needs a signed-in approver."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.actions.auth import ApproverAuth
from app.config import Settings
from app.deps import get_action_service, get_approver_auth
from app.main import app
from tests.conftest import FakeK8s
from tests.fake_kube_api import FakeKubeApi
from tests.test_actions_api import DEP, NS, POD, call
from tests.test_approver_auth import ALICE_PW, APPROVERS, BOB_TOKEN, login, make, propose  # noqa: F401
from tests.test_multi_replica import SharedCluster, replica

READ_PATHS = ["/actions", "/actions/{id}", "/audit"]
PUBLIC_PATHS = ["/health", "/actions/config"]


def paths(action_id):
    return [p.format(id=action_id) for p in READ_PATHS]


def test_reads_without_sign_in_are_401(make):  # noqa: F811
    client, *_ = make()
    action = propose(client)
    for path in paths(action["id"]):
        r = client.get(path)
        assert r.status_code == 401, path
        assert r.headers.get("www-authenticate") == "Bearer"
        assert "Sign in" in r.json()["detail"]


def test_reads_with_bad_token_are_401(make):  # noqa: F811
    client, *_ = make()
    action = propose(client)
    other = ApproverAuth(Settings(actions_approvers=APPROVERS, actions_auth_secret="a-different-secret"))
    foreign, _ = other.issue_token("alice")
    for bad in ["garbage", foreign, "not-a-real-api-token"]:
        for path in paths(action["id"]):
            r = client.get(path, headers={"Authorization": f"Bearer {bad}"})
            assert r.status_code == 401, (bad, path)
            assert "Invalid or expired" in r.json()["detail"]


def test_expired_token_cannot_read(make):  # noqa: F811
    client, _, _, clock = make(actions_auth_token_ttl_seconds=60)
    action = propose(client)
    headers = login(client)
    assert client.get("/audit", headers=headers).status_code == 200
    clock.t += 61
    for path in paths(action["id"]):
        assert client.get(path, headers=headers).status_code == 401, path


def test_signed_in_approver_can_read(make):  # noqa: F811
    client, *_ = make()
    action = propose(client)
    headers = login(client)
    listing = client.get("/actions", headers=headers)
    assert listing.status_code == 200 and listing.json()["count"] == 1
    detail = client.get(f"/actions/{action['id']}", headers=headers)
    assert detail.status_code == 200 and detail.json()["id"] == action["id"]
    assert "timeline" in detail.json()
    audit = client.get("/audit", headers=headers)
    assert audit.status_code == 200 and audit.json()["count"] >= 1
    # filters still work
    assert client.get("/audit", params={"action_id": action["id"]}, headers=headers).status_code == 200
    assert client.get("/actions", params={"status": "proposed"}, headers=headers).json()["count"] == 1


def test_api_token_can_read(make):  # noqa: F811
    client, *_ = make()
    action = propose(client)
    headers = {"Authorization": f"Bearer {BOB_TOKEN}"}
    for path in paths(action["id"]):
        assert client.get(path, headers=headers).status_code == 200, path


def test_unknown_action_is_still_401_before_404_without_sign_in(make):  # noqa: F811
    client, *_ = make()
    assert client.get("/actions/does-not-exist").status_code == 401
    assert client.get("/actions/does-not-exist", headers=login(client)).status_code == 404


def test_no_approvers_configured_reads_fail_closed(make):  # noqa: F811
    client, *_ = make(actions_approvers="")
    action = propose(client)
    for path in paths(action["id"]):
        r = client.get(path)
        assert r.status_code == 503 and "no approvers are configured" in r.json()["detail"], path


def test_auth_off_keeps_reads_open(make):  # noqa: F811
    client, *_ = make(actions_approver_auth_required=False, actions_approvers="")
    action = propose(client)
    for path in paths(action["id"]):
        assert client.get(path).status_code == 200, path
        # a stray invalid header doesn't change the old open behaviour
        assert client.get(path, headers={"Authorization": "Bearer junk"}).status_code == 200, path


def test_public_endpoints_stay_public(make):  # noqa: F811
    client, *_ = make()
    for path in PUBLIC_PATHS:
        assert client.get(path).status_code == 200, path
    # Diagnosis, anomaly and disruption endpoints never consult approver auth: their
    # handlers take no Authorization header and return no action or audit data.


def test_propose_still_allowed_without_sign_in(make):  # noqa: F811
    client, *_ = make()
    r = client.post(f"/pods/{NS}/{POD}/actions/propose")
    assert r.status_code == 200 and len(r.json()["actions"]) == 1


# ------------------------------------------------------------------ shared (multi-replica) mode
@pytest.fixture
def shared(monkeypatch, sample_pod, sample_events, sample_logs):
    monkeypatch.setattr("app.k8s_client.to_pod_summary", lambda pod: pod)
    api, cluster = FakeKubeApi(), SharedCluster()
    pod = sample_pod.model_copy(update={"name": POD, "namespace": NS})
    services = []
    for calls in ([call("restart_deployment", namespace=NS, name=DEP, reason="x")], []):
        svc = replica(api, cluster, calls, actions_approvers=APPROVERS,
                      actions_store_backend="kubernetes", actions_auth_secret="shared-test-secret")
        svc.k8s = FakeK8s(evidence={(NS, POD): (pod, sample_events, sample_logs)})
        services.append(svc)
    settings = dict(actions_approvers=APPROVERS, actions_store_backend="kubernetes",
                    actions_auth_secret="shared-test-secret")
    auths = [ApproverAuth(Settings(**settings)), ApproverAuth(Settings(**settings))]
    yield services, auths
    app.dependency_overrides.clear()


def use(services, auths, i):
    app.dependency_overrides[get_action_service] = lambda: services[i]
    app.dependency_overrides[get_approver_auth] = lambda: auths[i]


def test_shared_mode_reads_need_sign_in_on_every_replica(shared):
    services, auths = shared
    client = TestClient(app)
    use(services, auths, 0)
    [action] = client.post(f"/pods/{NS}/{POD}/actions/propose").json()["actions"]
    token = client.post("/auth/login", json={"username": "alice", "password": ALICE_PW}).json()["token"]
    headers = {"Authorization": f"Bearer {token}"}
    for i in (0, 1):
        use(services, auths, i)
        for path in paths(action["id"]):
            assert client.get(path).status_code == 401, (i, path)
            assert client.get(path, headers={"Authorization": "Bearer junk"}).status_code == 401, (i, path)
            assert client.get(path, headers=headers).status_code == 200, (i, path)
    # the session issued by replica 0 reads replica 1's view of the same shared state
    use(services, auths, 1)
    assert client.get(f"/actions/{action['id']}", headers=headers).json()["id"] == action["id"]


def test_shared_mode_without_signing_secret_reads_fail_closed(shared):
    services, _ = shared
    client = TestClient(app)
    broken = ApproverAuth(Settings(actions_approvers=APPROVERS, actions_store_backend="kubernetes"))
    app.dependency_overrides[get_action_service] = lambda: services[0]
    app.dependency_overrides[get_approver_auth] = lambda: broken
    for path in ["/actions", "/audit"]:
        assert client.get(path).status_code == 503, path
