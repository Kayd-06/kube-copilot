"""What the Deployment's latest rollout changed, and whether the failure points at one of those changes.

Computed from Kubernetes state (ReplicaSet revisions, the pod-template diff,
container states, events, metrics) so the model does not have to guess:

- "NO ROLLOUT": the Deployment is at revision 1. Nothing was ever rolled out,
  so a rollout can't be the cause.
- "LINKED": a failure signal points at a field the latest rollout changed (for
  example the pod can't pull the image the rollout introduced, or a Secret the
  rollout started to reference is missing). Rolling back undoes the cause.
- "NOT LINKED": the pod is failing but no failure signal points at a changed
  field. The previous revision would very likely fail the same way.

Logs are only used to match an error line against an env var the rollout
changed (its name or new value), never to decide health.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from typing import Any

from app.models import DependencyStatus, PodEvent, PodLogs, PodSummary, PodUsage

THROTTLED_HIGH = 0.25
PULL_REASONS = {"ErrImagePull", "ImagePullBackOff", "InvalidImageName", "ErrImageNeverPull", "RegistryUnavailable"}
CONFIG_REASONS = {"CreateContainerConfigError", "CreateContainerError"}
_DIFF = re.compile(r"^([~+-]) (\S+): (.*)$")
_ERROR_LINE = re.compile(r"\b(error|fatal|panic|invalid|exception|failed|refused|cannot|can't)\b", re.IGNORECASE)
_CPU = re.compile(r"^(\d+(?:\.\d+)?)(m?)$")
_MEM_UNITS = {"Ki": 2**10, "Mi": 2**20, "Gi": 2**30, "Ti": 2**40, "K": 1e3, "M": 1e6, "G": 1e9, "T": 1e12, "": 1}
_MEM = re.compile(r"^(\d+(?:\.\d+)?)(Ki|Mi|Gi|Ti|K|M|G|T|)$")


@dataclass
class Change:
    op: str  # ~ + -
    path: str
    before: Any = None
    after: Any = None

    @property
    def kind(self) -> str:
        p = self.path
        if p.startswith("spec.initContainers"):
            return "init_container"
        if p.startswith("metadata."):
            return "metadata"
        if re.search(r"\.(livenessProbe|readinessProbe|startupProbe)\b", p):
            return "probe"
        if ".resources." in p:
            return "resources"
        if re.search(r"\.image$", p):
            return "image"
        if re.search(r"\.(command|args)$", p):
            return "command"
        if ".envFrom" in p:
            return "env_from"
        if ".env[" in p:
            return "env"
        if p.startswith(("spec.nodeSelector", "spec.affinity", "spec.tolerations", "spec.nodeName")):
            return "scheduling"
        if p.startswith("spec.volumes") or ".volumeMounts" in p:
            return "volume"
        return "other"

    @property
    def env_name(self) -> str | None:
        m = re.search(r"\.env\[([^\]]+)\]", self.path)
        return m.group(1) if m else None


@dataclass
class RolloutAssessment:
    status: str  # no_deployment | no_rollout | previous_unknown | no_changes | rollout
    deployment: str | None = None
    revision: int | None = None
    previous_revision: int | None = None
    changes: list[Change] = field(default_factory=list)
    links: list[str] = field(default_factory=list)
    failing: bool = False

    @property
    def linked(self) -> bool:
        return bool(self.links)


def _parse(value: str) -> Any:
    value = value.strip()
    try:
        return json.loads(value)
    except ValueError:
        return value


def parse_diff(lines: list[str] | None) -> list[Change]:
    out = []
    for line in lines or []:
        m = _DIFF.match(line)
        if not m:
            continue
        op, path, rest = m.groups()
        if op == "~" and " -> " in rest:
            before, after = rest.split(" -> ", 1)
            out.append(Change(op, path, _parse(before), _parse(after)))
        elif op == "+":
            out.append(Change(op, path, None, _parse(rest)))
        elif op == "-":
            out.append(Change(op, path, _parse(rest), None))
    return out


def _quantity(path: str, value: Any) -> float | None:
    if not isinstance(value, (str, int, float)):
        return None
    value = str(value)
    if path.endswith(".cpu"):
        m = _CPU.match(value)
        return float(m.group(1)) / (1000 if m.group(2) else 1) if m else None
    m = _MEM.match(value)
    return float(m.group(1)) * _MEM_UNITS[m.group(2)] if m else None


def _direction(ch: Change) -> str | None:
    before, after = _quantity(ch.path, ch.before), _quantity(ch.path, ch.after)
    if before is None or after is None or before == after:
        return None
    return "lowered" if after < before else "raised"


def _names(value: Any) -> list[str]:
    if isinstance(value, str):
        return [value]
    if isinstance(value, list):
        return [v for v in value if isinstance(v, str)]
    return []


def _ref_names(changes: list[Change]) -> dict[str, Change]:
    """ConfigMap/Secret/PVC names that the new revision references through a changed field."""
    out: dict[str, Change] = {}
    for ch in changes:
        if ch.op == "-":
            continue
        if re.search(r"(secretName|claimName|configMap\.name|secretKeyRef\.(name|key)|configMapKeyRef\.(name|key)|"
                     r"configMapRef\.name|secretRef\.name|\.items\[\d+\]\.key)$", ch.path):
            for n in _names(ch.after):
                out[n] = ch
    return out


def _short(value: Any, limit: int = 90) -> str:
    text = value if isinstance(value, str) else json.dumps(value, default=str)
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _error_lines(logs: PodLogs | None) -> list[str]:
    text = "\n".join(t for t in ((logs.current if logs else None), (logs.previous if logs else None)) if t)
    return [line for line in text.splitlines() if _ERROR_LINE.search(line)]


def assess(
    deployment: Any,
    pod: PodSummary,
    events: list[PodEvent],
    logs: PodLogs | None = None,
    usage: PodUsage | None = None,
    dependencies: list[DependencyStatus] | None = None,
) -> RolloutAssessment:
    """Never raises on odd input; unknown shapes just produce fewer links."""
    if deployment is None:
        return RolloutAssessment(status="no_deployment")
    name = getattr(deployment, "name", None)
    revision = getattr(deployment, "revision", None)
    previous = getattr(deployment, "previous_revision", None)
    base = dict(deployment=name, revision=revision, previous_revision=previous)
    if previous is None:
        return RolloutAssessment(status="no_rollout" if (revision or 1) <= 1 else "previous_unknown", **base)
    changes = [c for c in parse_diff(getattr(deployment, "template_diff", None)) if c.kind != "metadata"]
    if not changes:
        return RolloutAssessment(status="no_changes", **base)

    reasons = {c.reason for c in pod.containers if c.reason} | ({pod.reason} if pod.reason else set())
    warnings = [e for e in events if e.type == "Warning"]
    warn_text = " ".join(f"{e.reason} {e.message}" for e in warnings)
    messages = " ".join(filter(None, [pod.message, *(c.message for c in pod.containers)]))
    pull_fail = bool(reasons & PULL_REASONS) or bool(re.search(r"(Failed to pull image|ErrImagePull|InvalidImageName"
                                                                r"|ImagePullBackOff)", warn_text))
    mount_fail = any(e.reason in {"FailedMount", "FailedAttachVolume"} for e in warnings)
    config_fail = bool(reasons & CONFIG_REASONS)
    sched_fail = any(e.reason == "FailedScheduling" for e in warnings)
    probe_events = {kind for kind in ("Liveness", "Readiness", "Startup")
                    if re.search(rf"{kind} probe failed", warn_text)}
    oom = "OOMKilled" in reasons or "OOMKill" in warn_text or "OOMKilled" in messages
    throttled = any((c.cpu_throttled_ratio or 0) >= THROTTLED_HIGH for c in (usage.containers if usage else []))
    init_names = {m.group(1) for c in changes if (m := re.match(r"spec\.initContainers\[([^\]]+)\]", c.path))}
    init_fail = (any(r.startswith("Init:") for r in reasons) or bool(re.search(r"init container", warn_text, re.I))
                 or any(re.search(rf"failed container {re.escape(n)}\b", warn_text) for n in init_names))
    crashing = (pod.restart_count > 0 or "CrashLoopBackOff" in reasons or "Error" in reasons
                or any((c.exit_code or 0) != 0 for c in pod.containers))
    not_ready = pod.phase not in {"Running", "Succeeded"} or not pod.ready
    failing = any([pull_fail, mount_fail, config_fail, sched_fail, probe_events, oom, throttled, init_fail,
                   crashing, not_ready])

    links: list[str] = []
    by_kind: dict[str, list[Change]] = {}
    for ch in changes:
        by_kind.setdefault(ch.kind, []).append(ch)

    if pull_fail and "image" in by_kind:
        ch = by_kind["image"][0]
        links.append(
            f"the pod cannot pull or use its image, and this rollout changed the image ({_short(ch.before)} -> "
            f"{_short(ch.after)}). Pull, registry and registry-DNS errors for an image the rollout introduced are "
            "caused by the rollout, not by an outside outage")
    refs = _ref_names(changes)
    if mount_fail or config_fail:
        hit = [n for n in refs if n in warn_text or n in messages]
        for n in hit or (list(refs) if refs else []):
            ch = refs[n]
            links.append(f"the pod cannot mount or read {n!r}, which this rollout started referencing ({ch.path})"
                         + ("" if n in hit else "; the error does not name it, check it"))
        if (mount_fail or config_fail) and not refs and ("volume" in by_kind or "env_from" in by_kind):
            links.append("the pod cannot create its container or mount a volume, and this rollout changed its "
                         "volumes/envFrom")
    if sched_fail and ("scheduling" in by_kind or any(_direction(c) == "raised" and ".requests." in c.path
                                                      for c in by_kind.get("resources", []))):
        links.append("the pod cannot be scheduled, and this rollout changed its scheduling constraints or raised "
                     "its resource requests")
    for kind in sorted(probe_events):
        if any(kind.lower() + "Probe" in c.path for c in by_kind.get("probe", [])):
            links.append(f"the {kind.lower()} probe fails, and this rollout added or changed that probe")
    lowered = [c for c in by_kind.get("resources", []) if _direction(c) == "lowered" and ".limits." in c.path]
    if oom and any(c.path.endswith(".memory") for c in lowered):
        links.append("the container is OOMKilled, and this rollout lowered its memory limit")
    if throttled and any(c.path.endswith(".cpu") for c in lowered):
        links.append("the container is CPU-throttled, and this rollout lowered its CPU limit")
    if init_fail and "init_container" in by_kind:
        links.append("an init container fails, and this rollout added or changed the init containers")
    if crashing and "command" in by_kind:
        links.append("the container keeps exiting, and this rollout changed its command/args")
    if crashing and "image" in by_kind and not pull_fail:
        links.append("the container keeps exiting, and this rollout changed its image")
    errors = _error_lines(logs)
    dep_targets = {d.target: d for d in (dependencies or []) if not d.exists or d.ready_pods == 0}
    for ch in by_kind.get("env", []):
        env = ch.env_name
        new = ch.after if isinstance(ch.after, str) else None
        if new and new in dep_targets:
            links.append(f"env {env} was changed by this rollout to {new!r}, which points at a Service that is "
                         "missing or down (see Dependencies)")
            continue
        if not (crashing or not_ready) or not env:
            continue
        name_re = re.compile(rf"(?<![A-Za-z0-9_]){re.escape(env)}(?![A-Za-z0-9_])")
        hit = next((line for line in errors if name_re.search(line) or (new and len(new) >= 4 and new in line)), None)
        if hit:
            links.append(f"an error line in the logs names env {env}, which this rollout changed: "
                         f"{_short(hit.strip(), 140)}")
    seen: set[str] = set()
    links = [x for x in links if not (x in seen or seen.add(x))]
    return RolloutAssessment(status="rollout", changes=changes, links=links, failing=failing, **base)


def assessment_lines(a: RolloutAssessment) -> list[str]:
    """Prompt section. Facts first, then one verdict line."""
    head = "Rollout evidence (from the Deployment's ReplicaSet revisions and the pod-template diff; factual):"
    if a.status == "no_deployment":
        return [head, "- the pod is not managed by a Deployment; there is no rollout history to check."]
    if a.status == "no_rollout":
        return [head, f"- Deployment {a.deployment} is at revision {a.revision or 1} with no previous revision.",
                "- verdict: NO ROLLOUT has happened. Do not attribute anything to a rollout, a new revision or a "
                "template change. If pods were replaced, something else did it (killed, deleted, evicted, node "
                "problems) and the ReplicaSet recreated them."]
    if a.status == "previous_unknown":
        return [head, f"- Deployment {a.deployment} is at revision {a.revision}; the previous ReplicaSet is gone, so "
                "what the last rollout changed is unknown. Do not claim a specific template change."]
    if a.status == "no_changes":
        return [head, f"- latest rollout revision {a.previous_revision} -> {a.revision} changed nothing in the pod "
                "template (a restart); it cannot be the cause of a template problem."]
    kinds = sorted({c.kind for c in a.changes})
    out = [head, f"- latest rollout: revision {a.previous_revision} -> {a.revision} of Deployment {a.deployment}; "
                 f"changed: {', '.join(kinds)} ({len(a.changes)} field(s))."]
    if a.links:
        out += [f"- LINKED: {x}." for x in a.links]
        out.append("- verdict: ROLLOUT-CAUSED. The failure points at a field the latest rollout changed. Rolling "
                   "back undoes it; this outranks other explanations (a missing Secret/ConfigMap/volume, an image or "
                   "registry error, a missing Service) when the rollout introduced that reference.")
    elif a.failing:
        out.append("- verdict: NOT LINKED. The pod is failing, but no failure signal points at a field this rollout "
                   "changed. The previous revision would most likely fail the same way; look outside the pod "
                   "template (a dependency, a ConfigMap/Secret changed after the rollout, the node, a killed pod).")
    else:
        out.append("- verdict: no failure signal in Kubernetes state; a rollout by itself is not an incident.")
    return out


def rollout_lines(
    deployment: Any,
    pod: PodSummary,
    events: list[PodEvent],
    logs: PodLogs | None = None,
    usage: PodUsage | None = None,
    dependencies: list[DependencyStatus] | None = None,
) -> list[str]:
    try:
        return assessment_lines(assess(deployment, pod, events, logs, usage, dependencies))
    except Exception:  # noqa: BLE001 — evidence helper must never break a diagnosis
        return []
