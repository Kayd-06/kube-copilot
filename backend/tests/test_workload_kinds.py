"""Safe actions on StatefulSets and DaemonSets: policy, API flow, and the Kubernetes calls."""

from __future__ import annotations

import copy

import pytest
from fastapi.testclient import TestClient
from kubernetes.client import ApiException

from app.actions.cluster import ActionsCluster
from app.actions.models import ActionRequest
from app.actions.policy import DeploymentState, IncidentScope, PodState, PolicyConfig, TargetState, validate
from app.actions.proposer import build_tools
from app.actions.service import ActionService
from app.actions.store import ActionStore
from app.config import Settings
from app.deps import get_action_service, get_approver_auth
from app.actions.auth import ApproverAuth
from app.main import app
from tests.conftest import FakeK8s
from tests.test_actions_api import APPROVE, FakeProposer, call

NS = "copilot-demo"
CFG = PolicyConfig(
    enabled=True,
    allowed_namespaces=frozenset({NS, "kube-system"}),
    denied_namespaces=frozenset({"kube-system"}),
    scale_min=1,
    scale_max=5,
)


def req(kind, **params):
    return ActionRequest(kind=kind, params=params, rationale="t")


def sts(name="db", **kw):
    base = dict(namespace=NS, name=name, replicas=3, revision=2, previous_revision=1, kind="StatefulSet",
                update_strategy="RollingUpdate")
    base.update(kw)
    return DeploymentState(**base)


def ds(name="agent", **kw):
    base = dict(namespace=NS, name=name, replicas=3, revision=2, previous_revision=1, kind="DaemonSet",
                update_strategy="RollingUpdate")
    base.update(kw)
    return DeploymentState(**base)


STS_SCOPE = IncidentScope(namespace=NS, pod="db-0", deployment="db", workload_kind="StatefulSet")
DS_SCOPE = IncidentScope(namespace=NS, pod="agent-abcde", deployment="agent", workload_kind="DaemonSet")


# ------------------------------------------------------------------ policy
@pytest.mark.parametrize("kind", ["rollback_statefulset", "restart_statefulset"])
def test_statefulset_actions_allowed_on_own_statefulset(kind):
    assert validate(req(kind, namespace=NS, name="db"), CFG, STS_SCOPE, TargetState(deployment=sts())) == []


def test_scale_statefulset_within_bounds():
    assert validate(req("scale_statefulset", namespace=NS, name="db", replicas=4), CFG, STS_SCOPE,
                    TargetState(deployment=sts())) == []
    v = validate(req("scale_statefulset", namespace=NS, name="db", replicas=9), CFG, STS_SCOPE)
    assert any("outside the allowed range" in x for x in v)
    v = validate(req("scale_statefulset", namespace=NS, name="db", replicas=0), CFG, STS_SCOPE)
    assert any("outside the allowed range" in x for x in v)
    v = validate(req("scale_statefulset", namespace=NS, name="db", replicas=3), CFG, STS_SCOPE,
                 TargetState(deployment=sts()))
    assert any("no-op" in x for x in v)


def test_daemonset_rollback_and_restart_allowed_but_never_scale():
    for kind in ("rollback_daemonset", "restart_daemonset"):
        assert validate(req(kind, namespace=NS, name="agent"), CFG, DS_SCOPE, TargetState(deployment=ds())) == []
    v = validate(req("scale_daemonset", namespace=NS, name="agent", replicas=2), CFG, DS_SCOPE)
    assert any("not on the allowlist" in x for x in v)


def test_action_for_another_workload_kind_is_refused():
    v = validate(req("restart_deployment", namespace=NS, name="db"), CFG, STS_SCOPE)
    assert any("belongs to StatefulSet 'db'" in x and "restart_statefulset" in x for x in v)
    dep_scope = IncidentScope(namespace=NS, pod="web-1", deployment="web")
    v = validate(req("rollback_statefulset", namespace=NS, name="web"), CFG, dep_scope)
    assert any("belongs to Deployment 'web'" in x for x in v)
    v = validate(req("scale_statefulset", namespace=NS, name="agent", replicas=2), CFG, DS_SCOPE)
    assert any("belongs to DaemonSet 'agent'" in x for x in v)


def test_other_workload_or_namespace_is_out_of_scope():
    v = validate(req("restart_statefulset", namespace=NS, name="cache"), CFG, STS_SCOPE)
    assert any("not the incident's StatefulSet 'db'" in x for x in v)
    v = validate(req("restart_daemonset", namespace="other", name="agent"), CFG, DS_SCOPE)
    assert any("not on the allow list" in x or "not the incident namespace" in x for x in v)
    orphan = IncidentScope(namespace=NS, pod="lone", deployment=None, workload_kind=None)
    v = validate(req("restart_statefulset", namespace=NS, name="db"), CFG, orphan)
    assert any("not managed by a Deployment, StatefulSet or DaemonSet" in x for x in v)


def test_denied_namespace_still_refused_for_new_kinds():
    scope = IncidentScope(namespace="kube-system", pod="db-0", deployment="db", workload_kind="StatefulSet")
    for kind in ("restart_statefulset", "rollback_daemonset", "scale_statefulset"):
        params = {"namespace": "kube-system", "name": "db"}
        if kind.startswith("scale"):
            params["replicas"] = 2
        v = validate(req(kind, **params), CFG, scope)
        assert any("deny list" in x for x in v), kind


def test_ondelete_strategy_blocks_restart_and_rollback():
    for state, scope, kinds in (
        (sts(update_strategy="OnDelete"), STS_SCOPE, ("restart_statefulset", "rollback_statefulset")),
        (ds(update_strategy="OnDelete"), DS_SCOPE, ("restart_daemonset", "rollback_daemonset")),
    ):
        for kind in kinds:
            v = validate(req(kind, namespace=NS, name=state.name), CFG, scope, TargetState(deployment=state))
            assert any("OnDelete" in x for x in v), kind
    # scaling an OnDelete StatefulSet still works: it adds or removes pods directly
    state = sts(update_strategy="OnDelete")
    assert validate(req("scale_statefulset", namespace=NS, name="db", replicas=2), CFG, STS_SCOPE,
                    TargetState(deployment=state)) == []


def test_partitioned_statefulset_blocks_restart_and_rollback():
    state = sts(partition=2)
    for kind in ("restart_statefulset", "rollback_statefulset"):
        v = validate(req(kind, namespace=NS, name="db"), CFG, STS_SCOPE, TargetState(deployment=state))
        assert any("partition=2" in x for x in v)


def test_rollback_without_previous_controller_revision_refused():
    v = validate(req("rollback_statefulset", namespace=NS, name="db"), CFG, STS_SCOPE,
                 TargetState(deployment=sts(previous_revision=None)))
    assert any("no previous ControllerRevision" in x for x in v)


def test_missing_workload_refused():
    v = validate(req("restart_daemonset", namespace=NS, name="agent"), CFG, DS_SCOPE, TargetState(deployment=None))
    assert v == ["DaemonSet 'copilot-demo/agent' was not found"]


def test_extra_parameters_refused():
    v = validate(req("restart_statefulset", namespace=NS, name="db", force=True), CFG, STS_SCOPE)
    assert any("unexpected parameters" in x for x in v)


def test_tools_offered_depend_on_workload_kind():
    names = lambda wk: [t["function"]["name"] for t in build_tools(CFG, wk)]  # noqa: E731
    assert names("Deployment") == [
        "rollback_deployment", "restart_deployment", "scale_deployment", "delete_pod", "no_action"
    ]
    assert names("StatefulSet") == [
        "rollback_statefulset", "restart_statefulset", "scale_statefulset", "delete_pod", "no_action"
    ]
    assert names("DaemonSet") == ["rollback_daemonset", "restart_daemonset", "delete_pod", "no_action"]


# ------------------------------------------------------------------ API flow
class FakeWorkloadCluster:
    def __init__(self, workload_kind: str, workload: str, pod: str, controller_kind: str):
        self.workload_kind, self.workload, self.pod_name = workload_kind, workload, pod
        self.controller_kind = controller_kind
        self.replicas = 3
        self.applied: list[tuple[str, dict, bool]] = []
        self.crashlooping = True
        self.strategy = "RollingUpdate"

    def _state(self):
        return DeploymentState(
            namespace=NS, name=self.workload, replicas=self.replicas, ready=self.replicas, available=self.replicas,
            updated=self.replicas, generation=2, observed_generation=2, revision=2, previous_revision=1,
            kind=self.workload_kind, update_strategy=self.strategy,
        )

    def pod_state(self, namespace, name):
        if name != self.pod_name:
            return None
        return PodState(
            namespace=namespace, name=name, controller_kind=self.controller_kind,
            controller_name=self.workload if self.controller_kind != "ReplicaSet" else f"{self.workload}-6d5f7",
            deployment=self.workload if self.workload_kind == "Deployment" else None,
            crashlooping=self.crashlooping, restart_count=5,
            workload_kind=self.workload_kind, workload=self.workload,
        )

    def workload_state(self, kind, namespace, name):
        return self._state() if kind == self.workload_kind and name == self.workload else None

    def deployment_state(self, namespace, name):
        return self.workload_state("Deployment", namespace, name)

    def target_state(self, kind, params):
        if kind == "delete_pod":
            return TargetState(pod=self.pod_state(params["namespace"], params["name"]))
        from app.actions.models import ACTION_WORKLOAD

        return TargetState(deployment=self.workload_state(ACTION_WORKLOAD[kind], params["namespace"], params["name"]))

    def preview(self, kind, params):
        from app.actions.models import Preview

        self.applied.append((kind, params, True))
        return Preview(dry_run_ok=True, before={"replicas": self.replicas}, after={"replicas": self.replicas},
                       diff="-a\n+b")

    def apply(self, kind, params, dry_run):
        self.applied.append((kind, params, dry_run))
        return {"replicas": self.replicas}, {"replicas": params.get("replicas", self.replicas)}

    def workload_health(self, namespace, workload, kind="Deployment"):
        assert kind == self.workload_kind
        return self._state(), [], {}


@pytest.fixture
def make(monkeypatch, sample_pod, sample_events, sample_logs):
    monkeypatch.setattr("app.k8s_client.to_pod_summary", lambda pod: pod)

    def _make(calls, workload_kind="StatefulSet", workload="db", pod="db-0", controller_kind="StatefulSet"):
        settings = Settings(
            actions_enabled=True, actions_allowed_namespaces=NS, actions_verify_window_seconds=30,
            actions_verify_interval_seconds=5, actions_verify_stable_seconds=10,
        )
        clock = {"t": 0.0}
        cluster = FakeWorkloadCluster(workload_kind, workload, pod, controller_kind)
        proposer = FakeProposer(calls)
        service = ActionService(
            settings=settings, cluster=cluster, proposer=proposer, store=ActionStore(":memory:"),
            k8s=FakeK8s(evidence={(NS, pod): (sample_pod.model_copy(update={"name": pod, "namespace": NS}),
                                              sample_events, sample_logs)}),
            sleep=lambda s: clock.__setitem__("t", clock["t"] + s), monotonic=lambda: clock["t"],
            verify_in_background=False,
        )
        app.dependency_overrides[get_action_service] = lambda: service
        app.dependency_overrides[get_approver_auth] = lambda: ApproverAuth(
            Settings(actions_approver_auth_required=False)
        )
        return TestClient(app), service, cluster, proposer

    yield _make
    app.dependency_overrides.clear()


def propose(client, pod):
    r = client.post(f"/pods/{NS}/{pod}/actions/propose")
    assert r.status_code == 200, r.text
    return r.json()


def test_statefulset_rollback_proposed_approved_verified(make):
    client, _, cluster, proposer = make([call("rollback_statefulset", namespace=NS, name="db", reason="bad image")])
    [action] = propose(client, "db-0")["actions"]
    assert action["status"] == "proposed"
    assert action["target_kind"] == "StatefulSet" and action["workload_kind"] == "StatefulSet"
    assert action["workload"] == "db"
    assert all(dry for _, _, dry in cluster.applied)
    done = client.post(f"/actions/{action['id']}/approve", json=APPROVE).json()
    assert done["status"] == "resolved" and done["revertible"] is True
    assert ("rollback_statefulset", {"namespace": NS, "name": "db"}, False) in cluster.applied
    events = [e["event"] for e in client.get(f"/actions/{action['id']}").json()["timeline"]]
    assert events == ["proposed", "approved", "executed", "verification_started", "verified_resolved"]
    revert = client.post(f"/actions/{action['id']}/revert", json=APPROVE).json()
    assert revert["status"] == "proposed" and revert["kind"] == "rollback_statefulset"


def test_statefulset_scale_is_revertible_to_old_count(make):
    client, _, _, _ = make([call("scale_statefulset", namespace=NS, name="db", replicas=4, reason="capacity")])
    [action] = propose(client, "db-0")["actions"]
    done = client.post(f"/actions/{action['id']}/approve", json=APPROVE).json()
    assert done["revertible"] is True and done["revert_params"]["replicas"] == 3


def test_daemonset_restart_flow_and_pod_delete(make):
    client, _, cluster, _ = make([call("restart_daemonset", namespace=NS, name="agent", reason="stuck")],
                                 workload_kind="DaemonSet", workload="agent", pod="agent-abcde",
                                 controller_kind="DaemonSet")
    [action] = propose(client, "agent-abcde")["actions"]
    assert action["status"] == "proposed" and action["workload_kind"] == "DaemonSet"
    done = client.post(f"/actions/{action['id']}/approve", json=APPROVE).json()
    assert done["status"] == "resolved" and done["revertible"] is False


def test_daemonset_crashlooping_pod_can_be_deleted(make):
    client, _, _, _ = make([call("delete_pod", namespace=NS, name="agent-abcde", reason="stuck")],
                           workload_kind="DaemonSet", workload="agent", pod="agent-abcde",
                           controller_kind="DaemonSet")
    [action] = propose(client, "agent-abcde")["actions"]
    assert action["status"] == "proposed"
    assert action["workload"] == "agent" and action["workload_kind"] == "DaemonSet"


def test_deployment_action_on_statefulset_incident_is_blocked(make):
    client, _, cluster, _ = make([call("restart_deployment", namespace=NS, name="db", reason="x")])
    [action] = propose(client, "db-0")["actions"]
    assert action["status"] == "blocked"
    assert any("belongs to StatefulSet" in v for v in action["violations"])
    assert cluster.applied == []


def test_ondelete_change_between_proposal_and_approval_blocks(make):
    client, _, cluster, _ = make([call("restart_statefulset", namespace=NS, name="db", reason="x")])
    [action] = propose(client, "db-0")["actions"]
    assert action["status"] == "proposed"
    cluster.strategy = "OnDelete"
    r = client.post(f"/actions/{action['id']}/approve", json=APPROVE)
    assert r.status_code == 409 and "OnDelete" in r.json()["detail"]
    assert not any(not dry for _, _, dry in cluster.applied)


def test_approval_still_needs_authenticated_approver(make):
    client, _, cluster, _ = make([call("restart_statefulset", namespace=NS, name="db", reason="x")])
    [action] = propose(client, "db-0")["actions"]
    app.dependency_overrides[get_approver_auth] = lambda: ApproverAuth(Settings(actions_approvers=""))
    r = client.post(f"/actions/{action['id']}/approve", json={"actor": "alice"})
    assert r.status_code in {401, 503}
    assert not any(not dry for _, _, dry in cluster.applied)


# ------------------------------------------------------------------ Kubernetes calls
class Obj:
    def __init__(self, **kw):
        self.__dict__.update(kw)


def meta(name, uid=None, annotations=None, owners=None, generation=1):
    return Obj(name=name, uid=uid or name, annotations=annotations or {}, owner_references=owners or [],
               generation=generation, namespace=NS, deletion_timestamp=None)


def owner(kind, name, uid):
    return Obj(kind=kind, name=name, uid=uid, controller=True)


def template(image, labels=None):
    return {"metadata": {"labels": labels or {}, "annotations": {}}, "spec": {"containers": [{"name": "db", "image": image}]}}


class FakeApps:
    def __init__(self, kind):
        self.kind = kind
        self.patches = []
        uid = f"{kind}-uid"
        self_name = "db" if kind == "StatefulSet" else "agent"
        spec = Obj(
            replicas=3, selector=Obj(match_labels={"app": self_name}),
            template=Obj(metadata=Obj(annotations={}, labels={"app": self_name}),
                         spec=Obj(containers=[Obj(name="db", image="db:v2", command=None, args=None)])),
            update_strategy=Obj(type="RollingUpdate", rolling_update=Obj(partition=0)),
        )
        if kind == "StatefulSet":
            status = Obj(replicas=3, ready_replicas=3, available_replicas=3, updated_replicas=3, observed_generation=2,
                         current_revision=f"{self_name}-aaa", update_revision=f"{self_name}-bbb")
        else:
            status = Obj(desired_number_scheduled=3, number_ready=3, number_available=3, updated_number_scheduled=3,
                         observed_generation=2, current_revision=None, update_revision=f"{self_name}-bbb")
        self.obj = Obj(metadata=meta(self_name, uid=uid, generation=2), spec=spec, status=status)
        mk = lambda rev, image: Obj(  # noqa: E731
            metadata=meta(f"{self_name}-r{rev}", owners=[owner(kind, self_name, uid)]),
            revision=rev, data={"spec": {"template": template(image, {"controller-revision-hash": f"r{rev}"})}},
        )
        self.revisions = [mk(1, "db:v1"), Obj(metadata=meta(f"{self_name}-bbb", owners=[owner(kind, self_name, uid)]),
                                             revision=2, data={"spec": {"template": template("db:v2")}}),
                          # a revision of some other workload must be ignored
                          Obj(metadata=meta("other-r9", owners=[owner(kind, "other", "other-uid")]), revision=9,
                              data={"spec": {"template": template("x:v9")}})]
        self.api_client = None

    def _get(self, name, namespace=None):
        if name != self.obj.metadata.name:
            raise ApiException(status=404, reason="Not Found")
        return self.obj

    read_namespaced_stateful_set = _get
    read_namespaced_daemon_set = _get

    def list_namespaced_controller_revision(self, namespace, label_selector=None):
        return Obj(items=list(self.revisions))

    def _patch(self, name, namespace, body, dry_run=None):
        self.patches.append((self.kind, name, copy.deepcopy(body), dry_run))
        return self.obj

    patch_namespaced_stateful_set = _patch
    patch_namespaced_daemon_set = _patch

    def patch_namespaced_stateful_set_scale(self, name, namespace, body, dry_run=None):
        self.patches.append(("StatefulSet/scale", name, copy.deepcopy(body), dry_run))
        return Obj(spec=Obj(replicas=body["spec"]["replicas"]))


def cluster_for(kind):
    cluster = ActionsCluster(k8s=None)
    apps = FakeApps(kind)
    cluster._apis = lambda: (None, apps)
    return cluster, apps


def test_statefulset_state_reads_previous_controller_revision():
    cluster, _ = cluster_for("StatefulSet")
    state = cluster.workload_state("StatefulSet", NS, "db")
    assert state.kind == "StatefulSet" and state.replicas == 3
    assert state.revision == 2 and state.previous_revision == 1
    assert state.previous_summary["containers"][0]["image"] == "db:v1"
    assert any("db:v1" in line and "db:v2" in line for line in state.template_diff)
    assert state.update_strategy == "RollingUpdate" and state.partition == 0
    assert cluster.workload_state("StatefulSet", NS, "missing") is None


def test_daemonset_state_uses_scheduled_counts():
    cluster, _ = cluster_for("DaemonSet")
    state = cluster.workload_state("DaemonSet", NS, "agent")
    assert state.kind == "DaemonSet" and state.replicas == 3 and state.ready == 3 and state.updated == 3
    assert state.previous_revision == 1


def test_rollback_statefulset_patches_previous_template_and_dry_runs():
    cluster, apps = cluster_for("StatefulSet")
    before, after = cluster.apply("rollback_statefulset", {"namespace": NS, "name": "db"}, dry_run=True)
    [(kind, name, body, dry)] = apps.patches
    assert kind == "StatefulSet" and dry == "All"
    assert body[0]["op"] == "replace" and body[0]["path"] == "/spec/template"
    assert body[0]["value"]["spec"]["containers"][0]["image"] == "db:v1"
    assert "controller-revision-hash" not in body[0]["value"]["metadata"]["labels"]
    assert after["revision"] == "new revision with the template of revision 1"


def test_rollback_daemonset_and_restart_use_daemonset_patch():
    cluster, apps = cluster_for("DaemonSet")
    cluster.apply("rollback_daemonset", {"namespace": NS, "name": "agent"}, dry_run=False)
    cluster.apply("restart_daemonset", {"namespace": NS, "name": "agent"}, dry_run=True)
    (k1, _, b1, d1), (k2, _, b2, d2) = apps.patches
    assert k1 == "DaemonSet" and d1 is None and b1[0]["path"] == "/spec/template"
    assert k2 == "DaemonSet" and d2 == "All"
    assert "kubectl.kubernetes.io/restartedAt" in b2["spec"]["template"]["metadata"]["annotations"]


def test_scale_statefulset_patches_scale_subresource():
    cluster, apps = cluster_for("StatefulSet")
    before, after = cluster.apply("scale_statefulset", {"namespace": NS, "name": "db", "replicas": 4}, dry_run=True)
    [(kind, _, body, dry)] = apps.patches
    assert kind == "StatefulSet/scale" and body == {"spec": {"replicas": 4}} and dry == "All"
    assert after["replicas"] == 4


def test_rollback_without_history_raises():
    from app.actions.cluster import ActionExecutionError

    cluster, apps = cluster_for("StatefulSet")
    apps.revisions = [cr for cr in apps.revisions if cr.revision != 1]
    with pytest.raises(ActionExecutionError):
        cluster.apply("rollback_statefulset", {"namespace": NS, "name": "db"}, dry_run=True)
