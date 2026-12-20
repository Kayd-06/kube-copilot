"""Shared coordination for safe actions across backend replicas, using the Kubernetes API.

* ``KubernetesActionStore`` keeps action records and the audit log in ConfigMaps in the
  backend's own namespace, so every replica reads and writes the same state.
* ``LeaseLock`` is a distributed mutex backed by a coordination.k8s.io Lease. Approvals and
  rejections take it, so the status check, in-flight lock, cooldown and hourly cap are
  evaluated and committed by one replica at a time.
* ``SharedLoginThrottle`` keeps failed sign-in counts in one ConfigMap.

All writes use optimistic concurrency (resourceVersion), so two writers never overwrite
each other silently.
"""

from __future__ import annotations

import json
import logging
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from kubernetes import client
from kubernetes.client import ApiException

from app.actions.models import ActionRecord, AuditEvent
from app.actions.store import ActionStore
from app.k8s_client import K8sClient, K8sUnavailableError

logger = logging.getLogger(__name__)

MANAGED_BY = "kube-copilot"
KIND_LABEL = "kube-copilot.io/kind"
ACTION_ID_LABEL = "kube-copilot.io/action-id"
NAMESPACE_LABEL = "kube-copilot.io/namespace"
WORKLOAD_LABEL = "kube-copilot.io/workload"
STATUS_LABEL = "kube-copilot.io/status"
_MAX_RETRIES = 25


def _labels(kind: str, **extra: str) -> dict[str, str]:
    labels = {"app.kubernetes.io/managed-by": MANAGED_BY, KIND_LABEL: kind}
    labels.update({k: v for k, v in extra.items() if v})
    return labels


def _label_value(value: str) -> str:
    """Label values are limited to 63 chars of [A-Za-z0-9._-]; our ids and names already fit."""
    return value[:63]


class CoordinationUnavailableError(K8sUnavailableError):
    pass


class LockTimeoutError(Exception):
    pass


def _selector(kind: str) -> str:
    return f"app.kubernetes.io/managed-by={MANAGED_BY},{KIND_LABEL}={kind}"


class KubernetesActionStore(ActionStore):
    """ActionStore on ConfigMaps: one per action record, one per audit event, one counter.

    ConfigMaps are used rather than a shared SQLite file because SQLite locking is not
    reliable on network filesystems (RWX volumes), while the Kubernetes API gives
    consistent reads and compare-and-swap writes from any replica.
    """

    def __init__(
        self, k8s: K8sClient, namespace: str, prefix: str = "kube-copilot", core_api: Any = None
    ) -> None:
        # Deliberately does not call ActionStore.__init__: no local database is opened.
        self.k8s = k8s
        self.namespace = namespace
        self.prefix = prefix
        self._core_api = core_api
        self.path = f"configmaps:{namespace}"
        self._lock = threading.RLock()

    def _core(self) -> client.CoreV1Api:
        if self._core_api is not None:  # tests inject a fake API server
            return self._core_api
        self.k8s._ensure_connected()  # noqa: SLF001 — same connection as the read-only client
        return client.CoreV1Api()

    def _name(self, suffix: str) -> str:
        return f"{self.prefix}-actions-{suffix}"[:253]

    # ----- actions -----
    def save(self, record: ActionRecord) -> None:
        core = self._core()
        name = self._name(f"record-{record.id}")
        labels = _labels(
            "action-record",
            **{
                ACTION_ID_LABEL: _label_value(record.id),
                NAMESPACE_LABEL: _label_value(record.namespace),
                STATUS_LABEL: record.status.value,
            },
        )
        data = {"record.json": record.model_dump_json()}
        for _ in range(_MAX_RETRIES):
            try:
                existing = core.read_namespaced_config_map(name, self.namespace)
            except ApiException as exc:
                if exc.status != 404:
                    raise CoordinationUnavailableError(f"Could not read action store: {exc.reason}") from exc
                body = client.V1ConfigMap(
                    metadata=client.V1ObjectMeta(name=name, labels=labels), data=data
                )
                try:
                    core.create_namespaced_config_map(self.namespace, body)
                    return
                except ApiException as create_exc:
                    if create_exc.status == 409:
                        continue  # created concurrently; update it instead
                    raise CoordinationUnavailableError(
                        f"Could not write action store: {create_exc.reason}"
                    ) from create_exc
            existing.metadata.labels = labels
            existing.data = data
            try:
                core.replace_namespaced_config_map(name, self.namespace, existing)
                return
            except ApiException as exc:
                if exc.status == 409:
                    continue
                raise CoordinationUnavailableError(f"Could not write action store: {exc.reason}") from exc
        raise CoordinationUnavailableError("Action store is contended; try again")

    def get(self, action_id: str) -> ActionRecord | None:
        core = self._core()
        try:
            cm = core.read_namespaced_config_map(self._name(f"record-{action_id}"), self.namespace)
        except ApiException as exc:
            if exc.status == 404:
                return None
            raise CoordinationUnavailableError(f"Could not read action store: {exc.reason}") from exc
        return ActionRecord.model_validate_json((cm.data or {})["record.json"])

    def _list_kind(self, kind: str) -> list:
        core = self._core()
        items: list = []
        cont = None
        while True:
            try:
                page = core.list_namespaced_config_map(
                    self.namespace, label_selector=_selector(kind), limit=500, _continue=cont
                )
            except ApiException as exc:
                raise CoordinationUnavailableError(f"Could not list action store: {exc.reason}") from exc
            items.extend(page.items or [])
            cont = page.metadata._continue  # noqa: SLF001
            if not cont:
                return items

    def list(
        self, status: str | None = None, namespace: str | None = None, workload: str | None = None, limit: int = 100
    ) -> list[ActionRecord]:
        records = [
            ActionRecord.model_validate_json((cm.data or {})["record.json"]) for cm in self._list_kind("action-record")
        ]
        if status:
            records = [r for r in records if r.status.value == status]
        if namespace:
            records = [r for r in records if r.namespace == namespace]
        if workload:
            records = [r for r in records if r.workload == workload]
        records.sort(key=lambda r: r.created_at, reverse=True)
        return records[:limit]

    # ----- audit -----
    def _next_audit_id(self) -> int:
        core = self._core()
        name = self._name("audit-seq")
        for _ in range(_MAX_RETRIES):
            try:
                cm = core.read_namespaced_config_map(name, self.namespace)
            except ApiException as exc:
                if exc.status != 404:
                    raise CoordinationUnavailableError(f"Could not read audit counter: {exc.reason}") from exc
                body = client.V1ConfigMap(
                    metadata=client.V1ObjectMeta(name=name, labels=_labels("audit-seq")), data={"next": "2"}
                )
                try:
                    core.create_namespaced_config_map(self.namespace, body)
                    return 1
                except ApiException as create_exc:
                    if create_exc.status == 409:
                        continue
                    raise CoordinationUnavailableError(
                        f"Could not create audit counter: {create_exc.reason}"
                    ) from create_exc
            current = int((cm.data or {}).get("next", "1"))
            cm.data = {"next": str(current + 1)}
            try:
                core.replace_namespaced_config_map(name, self.namespace, cm)
                return current
            except ApiException as exc:
                if exc.status == 409:
                    continue
                raise CoordinationUnavailableError(f"Could not update audit counter: {exc.reason}") from exc
        raise CoordinationUnavailableError("Audit counter is contended; try again")

    def audit(self, event: str, actor: str, action_id: str | None = None, **detail: Any) -> AuditEvent:
        ts = datetime.now(timezone.utc)
        event_id = self._next_audit_id()
        payload = {"id": event_id, "ts": ts.isoformat(), "action_id": action_id, "event": event,
                   "actor": actor, "detail": detail}
        labels = _labels("audit-event", **{ACTION_ID_LABEL: _label_value(action_id or "")})
        body = client.V1ConfigMap(
            metadata=client.V1ObjectMeta(name=self._name(f"audit-{event_id:012d}"), labels=labels),
            data={"event.json": json.dumps(payload, default=str)},
        )
        try:
            self._core().create_namespaced_config_map(self.namespace, body)
        except ApiException as exc:
            raise CoordinationUnavailableError(f"Could not append to the audit log: {exc.reason}") from exc
        return AuditEvent(id=event_id, ts=ts, action_id=action_id, event=event, actor=actor, detail=detail)

    def audit_events(self, action_id: str | None = None, limit: int = 200) -> list[AuditEvent]:
        events = []
        for cm in self._list_kind("audit-event"):
            raw = json.loads((cm.data or {})["event.json"])
            events.append(
                AuditEvent(
                    id=raw["id"], ts=datetime.fromisoformat(raw["ts"]), action_id=raw.get("action_id"),
                    event=raw["event"], actor=raw["actor"], detail=raw.get("detail") or {},
                )
            )
        if action_id:
            events = [e for e in events if e.action_id == action_id]
            events.sort(key=lambda e: e.id)
        else:
            events.sort(key=lambda e: e.id, reverse=True)
        return events[:limit]


class LeaseLock:
    """Distributed mutex on a coordination.k8s.io/v1 Lease.

    Acquire = create the Lease, or replace it (with its resourceVersion) when it is free or
    expired. The API server accepts only one of two conflicting writes, so only one holder
    wins. A holder that crashes stops blocking others after ``ttl`` seconds.
    """

    def __init__(
        self,
        k8s: K8sClient,
        namespace: str,
        name: str,
        ttl_seconds: int = 60,
        wait_seconds: float = 20.0,
        poll_seconds: float = 0.2,
        coord_api: Any = None,
    ) -> None:
        self.k8s = k8s
        self.namespace = namespace
        self.name = name
        self.ttl = ttl_seconds
        self.wait = wait_seconds
        self.poll = poll_seconds
        self._coord_api = coord_api
        self._local = threading.Lock()  # threads inside one replica queue here first
        self._identity = f"{uuid.uuid4().hex}"

    def _api(self) -> client.CoordinationV1Api:
        if self._coord_api is not None:
            return self._coord_api
        self.k8s._ensure_connected()  # noqa: SLF001
        return client.CoordinationV1Api()

    def _try_acquire(self) -> bool:
        api = self._api()
        now = datetime.now(timezone.utc)
        try:
            lease = api.read_namespaced_lease(self.name, self.namespace)
        except ApiException as exc:
            if exc.status != 404:
                raise CoordinationUnavailableError(f"Could not read the actions lock: {exc.reason}") from exc
            body = client.V1Lease(
                metadata=client.V1ObjectMeta(name=self.name, labels=_labels("actions-lock")),
                spec=client.V1LeaseSpec(
                    holder_identity=self._identity, lease_duration_seconds=self.ttl,
                    acquire_time=now, renew_time=now,
                ),
            )
            try:
                api.create_namespaced_lease(self.namespace, body)
                return True
            except ApiException as create_exc:
                if create_exc.status == 409:
                    return False
                raise CoordinationUnavailableError(
                    f"Could not create the actions lock: {create_exc.reason}"
                ) from create_exc
        spec = lease.spec or client.V1LeaseSpec()
        holder = spec.holder_identity
        renewed = spec.renew_time or spec.acquire_time
        duration = spec.lease_duration_seconds or self.ttl
        if renewed is not None and renewed.tzinfo is None:
            renewed = renewed.replace(tzinfo=timezone.utc)
        expired = renewed is None or (now - renewed) > timedelta(seconds=duration)
        if holder and not expired:
            return False
        lease.spec = client.V1LeaseSpec(
            holder_identity=self._identity,
            lease_duration_seconds=self.ttl,
            acquire_time=now,
            renew_time=now,
            lease_transitions=(spec.lease_transitions or 0) + 1,
        )
        try:
            api.replace_namespaced_lease(self.name, self.namespace, lease)
            return True
        except ApiException as exc:
            if exc.status == 409:
                return False
            raise CoordinationUnavailableError(f"Could not take the actions lock: {exc.reason}") from exc

    def acquire(self) -> None:
        deadline = time.monotonic() + self.wait
        while True:
            if self._try_acquire():
                return
            if time.monotonic() >= deadline:
                raise LockTimeoutError(
                    f"Another backend replica is deciding an action (lock {self.name} is held); try again shortly"
                )
            time.sleep(self.poll)

    def release(self) -> None:
        api = self._api()
        for _ in range(_MAX_RETRIES):
            try:
                lease = api.read_namespaced_lease(self.name, self.namespace)
            except ApiException as exc:
                logger.warning("Could not read the actions lock to release it: %s", exc.reason)
                return
            if not lease.spec or lease.spec.holder_identity != self._identity:
                return  # expired and taken over; nothing to release
            lease.spec.holder_identity = None
            lease.spec.renew_time = datetime.now(timezone.utc)
            try:
                api.replace_namespaced_lease(self.name, self.namespace, lease)
                return
            except ApiException as exc:
                if exc.status == 409:
                    continue
                logger.warning("Could not release the actions lock: %s", exc.reason)
                return

    def __enter__(self) -> LeaseLock:
        self._local.acquire()
        try:
            self.acquire()
        except BaseException:
            self._local.release()
            raise
        return self

    def __exit__(self, *exc: object) -> None:
        try:
            self.release()
        finally:
            self._local.release()


class SharedLoginThrottle:
    """Failed sign-in counts shared by all replicas, in one ConfigMap (compare-and-swap writes)."""

    def __init__(
        self, k8s: K8sClient, namespace: str, prefix: str, max_failures: int, window_seconds: int,
        core_api: Any = None,
    ) -> None:
        self._core_api = core_api
        self.k8s = k8s
        self.namespace = namespace
        self.name = f"{prefix}-actions-login-failures"
        self.max_failures = max_failures
        self.window = window_seconds

    def _core(self) -> client.CoreV1Api:
        if self._core_api is not None:
            return self._core_api
        self.k8s._ensure_connected()  # noqa: SLF001
        return client.CoreV1Api()

    def _update(self, change) -> Any:
        core = self._core()
        for _ in range(_MAX_RETRIES):
            try:
                cm = core.read_namespaced_config_map(self.name, self.namespace)
            except ApiException as exc:
                if exc.status != 404:
                    raise CoordinationUnavailableError(f"Could not read login throttle: {exc.reason}") from exc
                cm = None
            data = json.loads((cm.data or {}).get("failures.json", "{}")) if cm is not None else {}
            now = time.time()
            data = {u: [t for t in ts if now - t < self.window] for u, ts in data.items()}
            data = {u: ts for u, ts in data.items() if ts}
            result = change(data, now)
            payload = {"failures.json": json.dumps(data)}
            try:
                if cm is None:
                    core.create_namespaced_config_map(
                        self.namespace,
                        client.V1ConfigMap(
                            metadata=client.V1ObjectMeta(name=self.name, labels=_labels("login-failures")),
                            data=payload,
                        ),
                    )
                else:
                    cm.data = payload
                    core.replace_namespaced_config_map(self.name, self.namespace, cm)
                return result
            except ApiException as exc:
                if exc.status == 409:
                    continue
                raise CoordinationUnavailableError(f"Could not update login throttle: {exc.reason}") from exc
        raise CoordinationUnavailableError("Login throttle is contended; try again")

    def blocked(self, username: str) -> bool:
        return bool(self._update(lambda data, now: len(data.get(username, [])) >= self.max_failures))

    def record_failure(self, username: str) -> None:
        def change(data, now):
            data.setdefault(username, []).append(now)

        self._update(change)

    def clear(self, username: str) -> None:
        self._update(lambda data, now: data.pop(username, None))
