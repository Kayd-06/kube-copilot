"""The chart's read-only ClusterRole must allow every Kubernetes read the backend performs."""

from pathlib import Path

RBAC = Path(__file__).resolve().parents[2] / "deploy" / "helm" / "kube-copilot" / "templates" / "rbac.yaml"


def test_read_clusterrole_can_get_services_for_dependency_check():
    # app/dependencies.py calls read_namespaced_service; without this rule the
    # dependency check silently returns nothing when running in a cluster.
    text = RBAC.read_text()
    assert 'resources: ["services"]' in text
    block = text.split('resources: ["services"]', 1)[1].split("- apiGroups", 1)[0]
    assert '"get"' in block
