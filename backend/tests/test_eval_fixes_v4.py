"""Rollout evidence (v4 fixes): rollout-caused failures beat the dependency rule, and no rollout means no rollout."""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path

import pytest

from app.actions.policy import DeploymentState
from app.actions.proposer import SYSTEM_PROMPT as PROPOSER_PROMPT
from app.actions.proposer import build_context
from app.llm_explainer import SYSTEM_PROMPT, build_user_prompt
from app.models import ContainerStateSummary, DependencyStatus, PodEvent, PodLogs, PodSummary
from app.rollout import assess, parse_diff, rollout_lines

T0 = datetime(2026, 12, 6, 10, 0, tzinfo=timezone.utc)


def _pod(reason=None, ready=False, restarts=0, phase="Pending", state="waiting") -> PodSummary:
    return PodSummary(
        name="api-1", namespace="shop", phase=phase, ready=ready, restart_count=restarts, created_at=T0, reason=reason,
        containers=[ContainerStateSummary(name="api", ready=ready, restart_count=restarts, state=state, reason=reason)],
    )


def _dep(diff=None, revision=2, previous=1) -> DeploymentState:
    return DeploymentState(namespace="shop", name="api", replicas=1, revision=revision, previous_revision=previous,
                           template_diff=diff)


def _warn(reason, message) -> PodEvent:
    return PodEvent(type="Warning", reason=reason, message=message, count=3)


def _verdict(lines):
    return next(line for line in lines if "verdict" in line)


def test_parse_diff_keeps_before_and_after():
    [ch] = parse_diff(['~ spec.containers[api].image: "busybox:1.36" -> "quay.io/acme/api:2"'])
    assert (ch.kind, ch.before, ch.after) == ("image", "busybox:1.36", "quay.io/acme/api:2")


def test_revision_one_says_no_rollout_in_both_prompts():
    pod = _pod(phase="Running", ready=True, state="running")
    dep = _dep(revision=1, previous=None)
    assert "NO ROLLOUT" in _verdict(rollout_lines(dep, pod, []))
    assert "NO ROLLOUT" in build_user_prompt(pod, [], PodLogs(current="ok", container="api"), deployment=dep)
    assert "NO ROLLOUT" in build_context(pod, [], PodLogs(current="ok", container="api"), dep)


def test_no_deployment_given_means_no_rollout_section():
    assert "Rollout evidence" not in build_user_prompt(_pod(), [], PodLogs(current="x", container="api"))


def test_image_pull_failure_after_image_change_is_rollout_caused():
    dep = _dep(['~ spec.containers[api].image: "busybox:1.36" -> "registry.corp.internal/api:2"'])
    events = [_warn("Failed", 'Failed to pull image "registry.corp.internal/api:2": dial tcp: lookup registry.corp.'
                              "internal: no such host")]
    a = assess(dep, _pod(reason="ImagePullBackOff"), events)
    assert a.linked and "ROLLOUT-CAUSED" in _verdict(rollout_lines(dep, _pod(reason="ImagePullBackOff"), events))
    assert "registry-DNS" in a.links[0]


def test_missing_secret_volume_added_by_rollout_is_rollout_caused():
    dep = _dep(['+ spec.containers[api].volumeMounts[tls].mountPath: "/etc/tls"',
                '+ spec.volumes[tls].secret.secretName: "api-tls"'])
    events = [_warn("FailedMount", 'MountVolume.SetUp failed for volume "tls" : secret "api-tls" not found')]
    a = assess(dep, _pod(reason="ContainerCreating"), events)
    assert a.linked and "api-tls" in a.links[0]


def test_dependency_down_with_unrelated_env_change_is_not_linked():
    dep = _dep(['~ spec.containers[api].env[APP_VERSION].value: "1.0.0" -> "1.0.1"'])
    down = DependencyStatus(source="env LEDGER_URL", target="http://ledger/", namespace="shop", service="ledger",
                            exists=True, backing_pods=0, ready_pods=0)
    logs = PodLogs(current="INFO api 1.0.1 starting\nERROR ledger request failed, exiting", container="api")
    pod = _pod(reason="CrashLoopBackOff", restarts=4, phase="Running")
    a = assess(dep, pod, [_warn("BackOff", "Back-off restarting failed container api")], logs, dependencies=[down])
    assert not a.linked and a.failing
    assert "NOT LINKED" in _verdict(rollout_lines(dep, pod, [], logs, dependencies=[down]))


def test_env_url_changed_to_missing_service_is_rollout_caused():
    dep = _dep(['~ spec.containers[api].env[PRICING_URL].value: "http://pricing/" -> "http://pricing-v2/"'])
    missing = DependencyStatus(source="env PRICING_URL", target="http://pricing-v2/", namespace="shop",
                               service="pricing-v2", exists=False)
    pod = _pod(reason="CrashLoopBackOff", restarts=3, phase="Running")
    a = assess(dep, pod, [], PodLogs(current="ERROR call failed", container="api"), dependencies=[missing])
    assert a.linked and "PRICING_URL" in a.links[0]


def test_env_error_line_links_only_the_changed_variable():
    dep = _dep(['~ spec.containers[api].env[PORT].value: "8080" -> "eighty"'])
    pod = _pod(reason="CrashLoopBackOff", restarts=2, phase="Running")
    assert assess(dep, pod, [], PodLogs(current='FATAL invalid PORT "eighty"', container="api")).linked
    assert not assess(dep, pod, [], PodLogs(current="FATAL DB_PORT is not a number", container="api")).linked


def test_raised_limits_on_a_healthy_pod_are_not_an_incident():
    dep = _dep(['~ spec.containers[api].resources.limits.cpu: "100m" -> "400m"'])
    pod = _pod(phase="Running", ready=True, state="running")
    a = assess(dep, pod, [])
    assert not a.linked and not a.failing
    assert "not an incident" in _verdict(rollout_lines(dep, pod, []))


def test_failing_init_container_added_by_rollout_is_rollout_caused():
    dep = _dep(['+ spec.initContainers[migrate].image: "busybox:1.36"'])
    events = [_warn("BackOff", "Back-off restarting failed container migrate in pod api-1_shop(uid)")]
    assert assess(dep, _pod(reason="PodInitializing"), events).linked


def test_odd_input_never_raises():
    assert rollout_lines(object(), _pod(), []) == [] or rollout_lines(object(), _pod(), [])


def test_prompts_scope_the_dependency_rule():
    assert "not a\n   dependency" in SYSTEM_PROMPT and "NO ROLLOUT" in SYSTEM_PROMPT
    assert "ROLLOUT-CAUSED" in SYSTEM_PROMPT
    assert "A Secret, ConfigMap, volume, image\n  or registry is not a dependency" in PROPOSER_PROMPT
    assert "never call rollback_deployment" in PROPOSER_PROMPT


FIXTURES = Path(__file__).resolve().parents[2] / "ml" / "data" / "llm_eval"


@pytest.mark.parametrize(("case", "verdict"), [
    ("heldout_v3/ho_secret_volume_rollout", "ROLLOUT-CAUSED"),
    ("heldout_v3/ho_img_quay_rollout", "ROLLOUT-CAUSED"),
    ("heldout_v3/ho_pod_kill_two", "NO ROLLOUT"),
    ("heldout_v3/ho_cpu_limit_rollout", "ROLLOUT-CAUSED"),
    ("heldout_v3/ho_trap_dependency_down", "NOT LINKED"),
    ("heldout_v3/ho_trap_secret_deleted", "NOT LINKED"),
    ("heldout_v3/ho_trap_configmap_reload", "NOT LINKED"),
    ("heldout_v3/ho_trap_node_cordoned", "NOT LINKED"),
    ("heldout_v3/ho_trap_healthy_retry_logs", "not an incident"),
    ("cases_v3/stale_dependency", "NO ROLLOUT"),
])
def test_rollout_verdict_on_frozen_incidents(case, verdict):
    import sys

    sys.path.insert(0, str(FIXTURES.parents[2]))
    from ml.llm_eval.fixtures import load_fixture

    fx = load_fixture(FIXTURES / f"{case}.json")
    lines = rollout_lines(fx.deployment, fx.pod, fx.events, fx.logs, fx.usage, fx.dependencies)
    assert verdict in _verdict(lines)
