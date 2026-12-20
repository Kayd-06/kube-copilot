"""Multiple backend replicas: shared Kubernetes store, Lease lock, shared login throttle."""

from __future__ import annotations

import json
import threading
import time
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app.actions.auth import ApproverAuth, hash_password
from app.actions.coordination import KubernetesActionStore, LeaseLock, LockTimeoutError, SharedLoginThrottle
from app.actions.models import ActionStatus
from app.actions.service import ActionConflictError, ActionService
from app.config import Settings
from app.deps import get_action_service, get_approver_auth
from app.main import app
from tests.conftest import FakeK8s
from tests.fake_kube_api import FakeKubeApi
from tests.test_actions_api import DEP, NS, POD, FakeCluster, FakeProposer, call

STORE_NS = "kube-copilot"


def store(api):
    return KubernetesActionStore(None, STORE_NS, "kc", core_api=api)


def lease(api, **kw):
    return LeaseLock(None, STORE_NS, "kc-actions-lock", poll_seconds=0.01, coord_api=api, **kw)


# ------------------------------------------------------------------ store
def test_store_roundtrip_and_audit_ids_increase_across_replicas():
    api = FakeKubeApi()
    a, b = store(api), store(api)
    rec = _record("abc123", "proposed")
    a.save(rec)
    assert b.get("abc123").id == "abc123"
    rec.status = ActionStatus.REJECTED
    b.save(rec)
    assert a.get("abc123").status == ActionStatus.REJECTED
    assert a.get("missing") is None
    ids = [a.audit("proposed", "llm", "abc123").id, b.audit("approved", "approver:alice", "abc123").id,
           a.audit("executed", "system", "abc123").id, b.audit("proposal_requested", "system").id]
    assert ids == [1, 2, 3, 4]
    assert [e.event for e in b.audit_events(action_id="abc123")] == ["proposed", "approved", "executed"]
    assert [e.id for e in a.audit_events()] == [4, 3, 2, 1]
    assert [r.id for r in a.list(status="rejected")] == ["abc123"]
    assert a.list(namespace="other") == []


def _record(action_id, status, workload=DEP):
    from app.actions.models import ActionRecord

    now = datetime.now(timezone.utc)
    return ActionRecord(id=action_id, created_at=now, updated_at=now, kind="restart_deployment",
                        params={"namespace": NS, "name": workload}, namespace=NS, target=workload,
                        target_kind="Deployment", workload=workload, status=ActionStatus(status))


def test_concurrent_audit_writes_get_unique_ids():
    api = FakeKubeApi()
    ids: list[int] = []
    lock = threading.Lock()

    def writer():
        s = store(api)
        for _ in range(10):
            e = s.audit("proposed", "llm")
            with lock:
                ids.append(e.id)

    threads = [threading.Thread(target=writer) for _ in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(ids) == list(range(1, 41))


# ------------------------------------------------------------------ lease
def test_lease_is_exclusive_and_released():
    api = FakeKubeApi()
    a, b = lease(api, wait_seconds=0.1), lease(api, wait_seconds=0.1)
    a.acquire()
    with pytest.raises(LockTimeoutError):
        b.acquire()
    a.release()
    b.acquire()
    b.release()


def test_expired_lease_of_crashed_holder_can_be_taken_over():
    api = FakeKubeApi()
    a, b = lease(api, ttl_seconds=30, wait_seconds=0.1), lease(api, wait_seconds=0.1)
    a.acquire()  # "crashes" without releasing
    obj = api.objects[("lease", STORE_NS, "kc-actions-lock")]
    obj.spec.renew_time = datetime.now(timezone.utc) - timedelta(seconds=31)
    b.acquire()
    a.release()  # the old holder must not release the new holder's lock
    c = lease(api, wait_seconds=0.1)
    with pytest.raises(LockTimeoutError):
        c.acquire()
    b.release()


def test_only_one_of_many_contenders_holds_the_lease():
    api = FakeKubeApi()
    holders = []
    active = {"n": 0, "max": 0}
    guard = threading.Lock()

    def worker():
        lk = lease(api, wait_seconds=10)
        for _ in range(5):
            with lk:
                with guard:
                    active["n"] += 1
                    active["max"] = max(active["max"], active["n"])
                time.sleep(0.002)
                with guard:
                    active["n"] -= 1
                    holders.append(1)

    threads = [threading.Thread(target=worker) for _ in range(6)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert active["max"] == 1 and len(holders) == 30


# ------------------------------------------------------------------ two replicas deciding actions
class SharedCluster(FakeCluster):
    """One fake cluster shared by both replicas; counts real (non-dry-run) writes."""

    def __init__(self):
        super().__init__()
        self.real_writes = 0
        self._wlock = threading.Lock()

    def apply(self, kind, params, dry_run):
        if not dry_run:
            with self._wlock:
                self.real_writes += 1
            time.sleep(0.05)
        return super().apply(kind, params, dry_run)


@pytest.fixture(autouse=True)
def _k8s_evidence(monkeypatch, sample_pod, sample_events, sample_logs):
    monkeypatch.setattr("app.k8s_client.to_pod_summary", lambda pod: pod)
    pod = sample_pod.model_copy(update={"name": POD, "namespace": NS})
    _EVIDENCE["k8s"] = FakeK8s(evidence={(NS, POD): (pod, sample_events, sample_logs)})


_EVIDENCE: dict = {}


def replica(api, cluster, calls, **overrides):
    settings = Settings(
        actions_enabled=True, actions_allowed_namespaces=NS, actions_verify_window_seconds=30,
        actions_verify_interval_seconds=5, actions_verify_stable_seconds=10, **overrides,
    )
    clock = {"t": 0.0}
    return ActionService(
        settings=settings, cluster=cluster, proposer=FakeProposer(calls), store=store(api),
        decision_lock=lease(api, wait_seconds=10),
        k8s=_EVIDENCE.get("k8s"),
        sleep=lambda s: clock.__setitem__("t", clock["t"] + s), monotonic=lambda: clock["t"],
        verify_in_background=False,
    )


def propose_on(service, n=1):
    out = []
    for _ in range(n):
        out += [a for a in service.propose(NS, POD).actions if a.status == ActionStatus.PROPOSED]
    return out


def race(fns):
    results = [None] * len(fns)
    barrier = threading.Barrier(len(fns))

    def run(i, fn):
        barrier.wait()
        try:
            results[i] = ("ok", fn())
        except Exception as exc:  # noqa: BLE001
            results[i] = (type(exc).__name__, str(exc))

    threads = [threading.Thread(target=run, args=(i, fn)) for i, fn in enumerate(fns)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    return results


def test_two_replicas_cannot_both_approve_the_same_action():
    api, cluster = FakeKubeApi(), SharedCluster()
    a = replica(api, cluster, [call("restart_deployment", namespace=NS, name=DEP, reason="x")])
    b = replica(api, cluster, [])
    [action] = propose_on(a)
    results = race([lambda: a.approve(action.id, "alice"), lambda: b.approve(action.id, "bob")])
    assert sorted(r[0] for r in results) == ["ActionConflictError", "ok"], results
    assert cluster.real_writes == 1


def test_two_replicas_cannot_run_two_actions_on_the_same_workload():
    api, cluster = FakeKubeApi(), SharedCluster()
    a = replica(api, cluster, [call("restart_deployment", namespace=NS, name=DEP, reason="x")])
    b = replica(api, cluster, [])
    first, second = propose_on(a, 2)
    results = race([lambda: a.approve(first.id, "alice"), lambda: b.approve(second.id, "bob")])
    assert sorted(r[0] for r in results) == ["ActionConflictError", "ok"], results
    assert cluster.real_writes == 1
    loser = second if results[0][0] == "ok" else first
    # the loser is still waiting for a human, not half-executed
    assert b.store.get(loser.id).status == ActionStatus.PROPOSED


def test_approve_on_one_replica_then_reject_on_the_other_conflicts():
    api, cluster = FakeKubeApi(), SharedCluster()
    a = replica(api, cluster, [call("restart_deployment", namespace=NS, name=DEP, reason="x")])
    b = replica(api, cluster, [])
    [action] = propose_on(a)
    results = race([lambda: a.approve(action.id, "alice"), lambda: b.reject(action.id, "bob")])
    assert sorted(r[0] for r in results) == ["ActionConflictError", "ok"], results


def test_cooldown_and_hourly_cap_are_shared_across_replicas():
    api, cluster = FakeKubeApi(), SharedCluster()
    a = replica(api, cluster, [call("restart_deployment", namespace=NS, name=DEP, reason="x")])
    b = replica(api, cluster, [])
    first, second = propose_on(a, 2)
    a.approve(first.id, "alice")
    with pytest.raises(Exception) as exc:
        b.approve(second.id, "bob")  # cooldown set by replica A
    assert "cooldown" in str(exc.value)

    api2, cluster2 = FakeKubeApi(), SharedCluster()
    a2 = replica(api2, cluster2, [call("restart_deployment", namespace=NS, name=DEP, reason="x")],
                 actions_cooldown_seconds=0, actions_max_per_hour=1)
    b2 = replica(api2, cluster2, [], actions_cooldown_seconds=0, actions_max_per_hour=1)
    first, second = propose_on(a2, 2)
    a2.approve(first.id, "alice")
    with pytest.raises(Exception) as exc:
        b2.approve(second.id, "bob")
    assert "Hourly cap" in str(exc.value)
    assert cluster2.real_writes == 1


def test_proposal_made_on_one_replica_is_visible_and_decidable_on_the_other():
    api, cluster = FakeKubeApi(), SharedCluster()
    a = replica(api, cluster, [call("restart_deployment", namespace=NS, name=DEP, reason="x")])
    b = replica(api, cluster, [])
    [action] = propose_on(a)
    assert b.detail(action.id).id == action.id
    done = b.approve(action.id, "bob")
    assert done.status == ActionStatus.RESOLVED
    assert [e.event for e in a.detail(action.id).timeline][:2] == ["proposed", "approved"]


def test_lock_timeout_becomes_conflict():
    api, cluster = FakeKubeApi(), SharedCluster()
    a = replica(api, cluster, [call("restart_deployment", namespace=NS, name=DEP, reason="x")])
    [action] = propose_on(a)
    holder = lease(api)
    holder.acquire()
    a._decision_lock = lease(api, wait_seconds=0.05)
    try:
        with pytest.raises(ActionConflictError):
            a.approve(action.id, "alice")
    finally:
        holder.release()
    assert cluster.real_writes == 0


# ------------------------------------------------------------------ approver sessions and throttle
PW = "replica-test-password"
APPROVERS = json.dumps([{"username": "alice", "password_hash": hash_password(PW, iterations=1000)}])


def test_shared_mode_requires_a_signing_secret():
    auth = ApproverAuth(Settings(actions_approvers=APPROVERS, actions_store_backend="kubernetes"))
    assert auth.config_error and "ACTIONS_AUTH_SECRET" in auth.config_error
    assert auth.authenticate("Bearer whatever") is None
    ok = ApproverAuth(Settings(actions_approvers=APPROVERS, actions_store_backend="kubernetes",
                               actions_auth_secret="shared"))
    assert ok.config_error is None


def test_session_from_one_replica_is_accepted_by_another_with_shared_secret():
    s = dict(actions_approvers=APPROVERS, actions_store_backend="kubernetes", actions_auth_secret="shared")
    a, b = ApproverAuth(Settings(**s)), ApproverAuth(Settings(**s))
    token, _ = a.login("alice", PW)
    assert b.authenticate(f"Bearer {token}").username == "alice"
    c = ApproverAuth(Settings(**{**s, "actions_auth_secret": "other"}))
    assert c.authenticate(f"Bearer {token}") is None


def test_failed_sign_ins_are_counted_across_replicas():
    api = FakeKubeApi()
    s = dict(actions_approvers=APPROVERS, actions_auth_secret="shared", actions_auth_max_login_failures=3)
    a, b = ApproverAuth(Settings(**s)), ApproverAuth(Settings(**s))
    for auth in (a, b):
        auth.shared_throttle = SharedLoginThrottle(None, STORE_NS, "kc", 3, 300, core_api=api)
    assert a.login("alice", "wrong") is None
    assert b.login("alice", "wrong") is None
    assert a.login("alice", "wrong") is None
    assert b.login_blocked("alice") and a.login_blocked("alice")
    # without the shared throttle each process only saw its own failures
    assert not ApproverAuth(Settings(**s)).login_blocked("alice")


def test_successful_login_clears_shared_failures():
    api = FakeKubeApi()
    s = dict(actions_approvers=APPROVERS, actions_auth_secret="shared", actions_auth_max_login_failures=3)
    a = ApproverAuth(Settings(**s))
    a.shared_throttle = SharedLoginThrottle(None, STORE_NS, "kc", 3, 300, core_api=api)
    a.login("alice", "wrong")
    assert a.login("alice", PW) is not None
    assert not a.shared_throttle.blocked("alice")


# ------------------------------------------------------------------ API across replicas
def test_api_proposal_on_replica_a_approved_on_replica_b(monkeypatch, sample_pod, sample_events, sample_logs):
    monkeypatch.setattr("app.k8s_client.to_pod_summary", lambda pod: pod)
    api, cluster = FakeKubeApi(), SharedCluster()
    pod = sample_pod.model_copy(update={"name": POD, "namespace": NS})
    services = []
    for calls in ([call("restart_deployment", namespace=NS, name=DEP, reason="x")], []):
        svc = replica(api, cluster, calls)
        svc.k8s = FakeK8s(evidence={(NS, POD): (pod, sample_events, sample_logs)})
        services.append(svc)
    auth = ApproverAuth(Settings(actions_approver_auth_required=False))
    app.dependency_overrides[get_approver_auth] = lambda: auth
    client = TestClient(app)
    try:
        app.dependency_overrides[get_action_service] = lambda: services[0]
        [action] = client.post(f"/pods/{NS}/{POD}/actions/propose").json()["actions"]
        app.dependency_overrides[get_action_service] = lambda: services[1]
        assert client.get(f"/actions/{action['id']}").status_code == 200
        r = client.post(f"/actions/{action['id']}/approve", json={"actor": "kunal"})
        assert r.status_code == 200 and r.json()["status"] == "resolved"
        app.dependency_overrides[get_action_service] = lambda: services[0]
        events = [e["event"] for e in client.get("/audit", params={"action_id": action["id"]}).json()["events"]]
        assert "approved" in events and "verified_resolved" in events
    finally:
        app.dependency_overrides.clear()
