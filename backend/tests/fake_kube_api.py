"""In-memory stand-in for the ConfigMap and Lease APIs, with resourceVersion conflict checks."""

from __future__ import annotations

import copy
import threading
from types import SimpleNamespace

from kubernetes.client import ApiException


class FakeKubeApi:
    def __init__(self):
        self.objects: dict[tuple[str, str, str], object] = {}
        self.rv = 0
        self.lock = threading.Lock()
        self.calls = 0

    def _next(self):
        self.rv += 1
        return str(self.rv)

    def _read(self, kind, name, ns):
        obj = self.objects.get((kind, ns, name))
        if obj is None:
            raise ApiException(status=404, reason="Not Found")
        return copy.deepcopy(obj)

    def _create(self, kind, ns, body):
        with self.lock:
            self.calls += 1
            key = (kind, ns, body.metadata.name)
            if key in self.objects:
                raise ApiException(status=409, reason="AlreadyExists")
            obj = copy.deepcopy(body)
            obj.metadata.resource_version = self._next()
            self.objects[key] = obj
            return copy.deepcopy(obj)

    def _replace(self, kind, name, ns, body):
        with self.lock:
            self.calls += 1
            key = (kind, ns, name)
            current = self.objects.get(key)
            if current is None:
                raise ApiException(status=404, reason="Not Found")
            if body.metadata.resource_version != current.metadata.resource_version:
                raise ApiException(status=409, reason="Conflict")
            obj = copy.deepcopy(body)
            obj.metadata.resource_version = self._next()
            self.objects[key] = obj
            return copy.deepcopy(obj)

    def _list(self, kind, ns, label_selector=None, **_):
        with self.lock:
            items = [copy.deepcopy(o) for (k, n, _), o in self.objects.items() if k == kind and n == ns]
        if label_selector:
            wanted = dict(part.split("=", 1) for part in label_selector.split(","))
            items = [o for o in items if all((o.metadata.labels or {}).get(k) == v for k, v in wanted.items())]
        return SimpleNamespace(items=items, metadata=SimpleNamespace(_continue=None))

    # ConfigMaps
    def read_namespaced_config_map(self, name, ns):
        with self.lock:
            return self._read("cm", name, ns)

    def create_namespaced_config_map(self, ns, body):
        return self._create("cm", ns, body)

    def replace_namespaced_config_map(self, name, ns, body):
        return self._replace("cm", name, ns, body)

    def list_namespaced_config_map(self, ns, label_selector=None, limit=None, _continue=None):
        return self._list("cm", ns, label_selector)

    # Leases
    def read_namespaced_lease(self, name, ns):
        with self.lock:
            return self._read("lease", name, ns)

    def create_namespaced_lease(self, ns, body):
        return self._create("lease", ns, body)

    def replace_namespaced_lease(self, name, ns, body):
        return self._replace("lease", name, ns, body)
