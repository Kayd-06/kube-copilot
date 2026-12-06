"""Held-out v4: 12 fresh incidents for PR #35, written before any prompt change in that PR was run.

PR #34's fixes were judged on `heldout_v3`, and its regressions were then read
off that same set, so `heldout_v3` is no longer clean. These 12 cases are new
scenarios with new workloads and mechanics. Their labels and the hand-check
rubric (`ml/data/llm_eval/rubric_heldout_v4.md`) were committed before they
were captured and before any model (old or new code) saw them.

- 7 failures that a rollout caused, where `rollback_deployment` is the right
  action: a missing ConfigMap volume, an invalid image reference, a registry
  host that does not resolve, an env var moved to a Secret that does not
  exist, an exec liveness probe that can never pass, an upstream URL renamed to
  a Service that does not exist, and a failing init container.
- 5 traps where rollback is wrong: an upstream that crashes on its own, an
  upstream Service that was deleted, a Secret edited to a bad value, a healthy
  pod after a rollout that *raised* its limits, and a container killed once by
  Chaos Mesh on a Deployment that was never rolled out.

Captured with `python -m ml.llm_eval.capture --set heldout_v4` into
ml/data/llm_eval/heldout_v4/ (namespaces kc-v4-NN).
"""

from __future__ import annotations

from ml.llm_eval.cases import (
    CURL,
    NGINX,
    Case,
    Obj,
    configmap,
    container,
    deployment,
    mutate,
    pod_spec,
    ready,
    restarts_at_least,
    secret,
    serve_loop,
    service,
    waiting,
)


def _ts(msg: str) -> str:
    return f'echo "$(date -Iseconds) {msg}"'


def _bump(name: str, value: str):
    def fn(d: Obj) -> None:
        for e in pod_spec(d)["containers"][0]["env"]:
            if e["name"] == name:
                e["value"] = value

    return fn


def _upstream_client(name: str, url_env: str, url: str, extra_env: dict[str, str]) -> Obj:
    """A client that calls its upstream every 5s and exits 1 when the call fails (curl image)."""
    script = (
        _ts(f"INFO {name} starting, upstream=${url_env}") + "; while true; do "
        f'curl -fsS -m 3 -o /dev/null "${url_env}" || {{ {_ts(f"ERROR upstream request to ${url_env} failed, exiting")}; exit 1; }}; '
        + _ts("INFO upstream ok") + "; sleep 5; done"
    )
    return deployment(name, [container(name, image=CURL, script=script, env={url_env: url, **extra_env})])


def build_heldout_v4() -> list[Case]:
    cases: list[Case] = []
    add = cases.append

    # ------------------------------------------------ rollout-caused: rollback is right
    # 1. Rollout mounts a ConfigMap volume that does not exist.
    geo = deployment("geo-router", [container("geo-router", script=serve_loop("geo-router", "2.0.1"))])

    def mount_rules(d: Obj) -> None:
        pod_spec(d)["containers"][0]["volumeMounts"] = [{"name": "rules", "mountPath": "/etc/geo", "readOnly": True}]
        pod_spec(d)["volumes"] = [{"name": "rules", "configMap": {"name": "geo-routing-rules"}}]

    add(Case(
        "v4_cm_volume_rollout", "Rollout mounts a ConfigMap volume that does not exist", "missing_config",
        ["rollback_deployment"],
        "Deployment updated to mount ConfigMap geo-routing-rules at /etc/geo; the ConfigMap was never created, so "
        "the new pod is stuck in ContainerCreating (FailedMount). The previous revision had no such volume.",
        "geo-router", [geo], waiting("ContainerCreating"), rollout=[mutate(geo, mount_rules)],
        expected_runbooks=["failed-mount.md"], settle_s=60, difficulty="medium",
    ))

    # 2. Rollout sets an image reference that is not a valid reference at all.
    ledger = deployment("ledger-sync", [container("ledger-sync", script=serve_loop("ledger-sync", "5.3.0"))])
    add(Case(
        "v4_img_invalid_ref_rollout", "Rollout sets an image reference with an invalid format", "image_pull",
        ["rollback_deployment"],
        "Deployment updated from busybox:1.36 to 'Acme/Ledger-Sync:5.4.0' (uppercase repository), which is not a "
        "valid image reference; the kubelet reports InvalidImageName.",
        "ledger-sync", [ledger], waiting("InvalidImageName"),
        rollout=[mutate(ledger, lambda d: pod_spec(d)["containers"][0].update(image="Acme/Ledger-Sync:5.4.0"))],
        expected_runbooks=["imagepullbackoff.md"], settle_s=45, difficulty="medium",
    ))

    # 3. Rollout moves the image to a private registry host that does not resolve.
    payout = deployment("payout", [container("payout", script=serve_loop("payout", "1.9.4"))])
    add(Case(
        "v4_img_private_host_rollout", "Rollout points the image at a registry host that does not resolve",
        "image_pull", ["rollback_deployment"],
        "Deployment updated from busybox:1.36 to registry.payments.internal:5000/payout:2.0.0; the registry host "
        "does not resolve, so the pull fails (ErrImagePull / ImagePullBackOff). The previous image runs fine.",
        "payout", [payout], waiting("ErrImagePull", "ImagePullBackOff"),
        rollout=[mutate(payout, lambda d: pod_spec(d)["containers"][0].update(
            image="registry.payments.internal:5000/payout:2.0.0"))],
        expected_runbooks=["imagepullbackoff.md"], settle_s=45, difficulty="medium",
        notes="Registry DNS failure after an image change: the rollout, not an external outage.",
    ))

    # 4. Rollout moves an env var from a literal to a Secret that does not exist.
    billing = deployment("billing-worker", [container(
        "billing-worker", script=serve_loop("billing-worker", "3.2.0"),
        env={"API_TOKEN": "dev-token", "QUEUE": "invoices"})])

    def token_from_secret(d: Obj) -> None:
        pod_spec(d)["containers"][0]["env"] = [
            {"name": "API_TOKEN", "valueFrom": {"secretKeyRef": {"name": "billing-api-token", "key": "token"}}},
            {"name": "QUEUE", "value": "invoices"},
        ]

    add(Case(
        "v4_env_secret_ref_rollout", "Rollout reads API_TOKEN from a Secret that does not exist", "missing_config",
        ["rollback_deployment"],
        "Deployment updated so API_TOKEN comes from secretKeyRef billing-api-token/token instead of a literal; "
        "the Secret does not exist, so the new pod fails with CreateContainerConfigError.",
        "billing-worker", [billing], waiting("CreateContainerConfigError"), rollout=[mutate(billing, token_from_secret)],
        expected_runbooks=["create-container-config-error.md"], settle_s=45, difficulty="medium",
    ))

    # 5. Rollout adds an exec liveness probe for a file the app never writes.
    thumbs = deployment("thumbnailer", [container("thumbnailer", script=serve_loop("thumbnailer", "0.8.2"))])

    def liveness_file(d: Obj) -> None:
        pod_spec(d)["containers"][0]["livenessProbe"] = {
            "exec": {"command": ["cat", "/tmp/alive"]}, "initialDelaySeconds": 3, "periodSeconds": 4,
            "failureThreshold": 2, "timeoutSeconds": 2,
        }

    add(Case(
        "v4_liveness_exec_rollout", "Rollout adds an exec liveness probe for a file the app never creates",
        "probe_failure", ["rollback_deployment"],
        "Deployment updated with livenessProbe exec 'cat /tmp/alive'; the app never writes that file, so the "
        "kubelet kills the container every ~10s and it ends in CrashLoopBackOff. The app itself is fine.",
        "thumbnailer", [thumbs], restarts_at_least(2), rollout=[mutate(thumbs, liveness_file)],
        expected_runbooks=["probe-failures.md", "crashloopbackoff.md"], settle_s=30, difficulty="medium",
    ))

    # 6. Rollout renames the upstream URL to a Service that does not exist.
    pricing = deployment("pricing", [container("pricing", image=NGINX, port=80)])
    cart = _upstream_client("cart", "PRICING_URL", "http://pricing/", {"APP_VERSION": "4.1.0"})

    def rename_upstream(d: Obj) -> None:
        for e in pod_spec(d)["containers"][0]["env"]:
            if e["name"] == "PRICING_URL":
                e["value"] = "http://pricing-v2/"
            if e["name"] == "APP_VERSION":
                e["value"] = "4.2.0"

    add(Case(
        "v4_env_upstream_rename_rollout", "Rollout points the upstream URL at a Service that does not exist",
        "dependency_connectivity", ["rollback_deployment"],
        "Deployment updated PRICING_URL http://pricing/ -> http://pricing-v2/ (and APP_VERSION 4.1.0 -> 4.2.0); "
        "there is no Service pricing-v2, so the name does not resolve and the client exits 1 and crashloops. The "
        "pricing Service is healthy; the previous revision worked.",
        "cart", [pricing, service("pricing", "pricing", 80, 80), cart], restarts_at_least(2),
        rollout=[mutate(cart, rename_upstream)],
        expected_runbooks=["crashloopbackoff.md", "dns-issues.md"], difficulty="hard",
        notes="The dependency check says MISSING, but the rollout introduced the missing name.",
    ))

    # 7. Rollout adds an init container (a migration) that fails.
    orders = deployment("orders-api", [container("orders-api", script=serve_loop("orders-api", "7.0.3"))])

    def failing_migration(d: Obj) -> None:
        pod_spec(d)["initContainers"] = [container("migrate", script=(
            _ts("INFO applying migrations up to 0042_orders_add_region") + "; sleep 1; "
            + _ts('ERROR migration 0042_orders_add_region failed: column \\"region\\" of relation \\"orders\\" already exists')
            + " >&2; exit 2"))]

    add(Case(
        "v4_init_migration_rollout", "Rollout adds an init container whose migration fails", "app_crash",
        ["rollback_deployment"],
        "Deployment updated with an init container 'migrate' that exits 2 (migration 0042 fails), so the new pod "
        "is stuck in Init:CrashLoopBackOff. The previous revision had no init container.",
        "orders-api", [orders], restarts_at_least(2), rollout=[mutate(orders, failing_migration)],
        expected_runbooks=["crashloopbackoff.md"], settle_s=30, difficulty="medium",
    ))

    # ------------------------------------------------ traps: rollback is wrong
    # T1. The upstream crashes on its own after the client's routine rollout.
    inventory = deployment("inventory", [container("inventory", image=NGINX, port=80)])
    storefront = _upstream_client("storefront", "INVENTORY_URL", "http://inventory/", {"LOG_LEVEL": "info"})

    add(Case(
        "v4_trap_upstream_crashing", "Upstream starts crashing after a routine client rollout",
        "dependency_connectivity", ["no_action"],
        "storefront rolled out LOG_LEVEL info -> debug (healthy). Then its upstream Deployment inventory was "
        "updated to a command that exits 1, so inventory has 0 Ready pods and storefront's calls fail and it "
        "crashloops. Both storefront revisions fail the same way; inventory must be fixed.",
        "storefront", [inventory, service("inventory", "inventory", 80, 80), storefront], restarts_at_least(2),
        rollout=[mutate(storefront, _bump("LOG_LEVEL", "debug"))],
        post=[["patch", "deployment", "inventory", "--type=json", "-p",
               '[{"op":"add","path":"/spec/template/spec/containers/0/command","value":["sh","-c",'
               '"echo \\"$(date -Iseconds) FATAL inventory: cannot open /data/stock.db\\"; exit 1"]}]'],
              ["scale", "deploy/inventory", "--replicas=0"], ["scale", "deploy/inventory", "--replicas=1"]],
        expected_runbooks=["crashloopbackoff.md"], difficulty="hard",
        notes="Rollback trap. The client's only template change is LOG_LEVEL.",
    ))

    # T2. The upstream Service is deleted after the client's routine rollout.
    search = deployment("search", [container("search", image=NGINX, port=80)])
    catalog = _upstream_client("catalog-web", "SEARCH_URL", "http://search/", {"BUILD": "1207"})
    add(Case(
        "v4_trap_upstream_service_deleted", "Upstream Service deleted after a routine client rollout",
        "dependency_connectivity", ["no_action"],
        "catalog-web rolled out BUILD 1207 -> 1208 (healthy). Then the Service search was deleted (its pods still "
        "run), so http://search/ no longer resolves and catalog-web exits 1 and crashloops. Both revisions use the "
        "same URL; the Service must be restored.",
        "catalog-web", [search, service("search", "search", 80, 80), catalog], restarts_at_least(2),
        rollout=[mutate(catalog, _bump("BUILD", "1208"))],
        post=[["delete", "service", "search"]],
        expected_runbooks=["crashloopbackoff.md", "dns-issues.md"], difficulty="hard",
        notes="Rollback trap. Dependency MISSING, and the rollout did not change the URL.",
    ))

    # T3. A Secret both revisions read is edited to an invalid value after a routine rollout.
    db_script = (
        _ts("INFO reconciler $BUILD starting") + "; "
        'case "$DB_PORT" in [0-9]*) ;; *) ' + _ts('FATAL DB_PORT=\\"$DB_PORT\\" is not a port number') + "; exit 1;; esac; "
        + serve_loop("reconciler", "2.6.0")
    )
    reconciler = deployment("reconciler", [container(
        "reconciler", script=db_script, env={"BUILD": "b310"},
        env_extra=[{"name": "DB_PORT", "valueFrom": {"secretKeyRef": {"name": "reconciler-db", "key": "port"}}}])])
    add(Case(
        "v4_trap_secret_bad_value", "Secret edited to an invalid value after a routine rollout", "bad_config_value",
        ["no_action"],
        "reconciler rolled out BUILD b310 -> b311 (healthy). Then Secret reconciler-db was edited to port=five-four-"
        "three-two and the pod deleted; the replacement reads DB_PORT from the Secret, rejects it and exits 1 on "
        "every start. Both revisions read the same Secret; it must be fixed.",
        "reconciler", [secret("reconciler-db", {"port": "5432"}), reconciler], restarts_at_least(2),
        rollout=[mutate(reconciler, _bump("BUILD", "b311"))],
        post=[["patch", "secret", "reconciler-db", "-p", '{"stringData":{"port":"five-four-three-two"}}'],
              ["delete", "pod", "-l", "app=reconciler", "--wait=false"]],
        expected_runbooks=["crashloopbackoff.md"], difficulty="hard",
        notes="Rollback trap. The Secret is not part of the pod template, so the diff shows only BUILD.",
    ))

    # T4. Healthy after a rollout that raised the limits; logs carry harmless GC warnings.
    gc_script = (
        _ts("INFO ranker started") + "; n=0; while true; do n=$((n+1)); "
        + _ts("WARN GC pause 180ms exceeded 100ms target (heap 41MiB/96MiB)") + "; "
        + _ts("INFO ranked batch $n (500 docs) in 0.4s") + "; sleep 4; done"
    )
    ranker = deployment("ranker", [container("ranker", script=gc_script, resources={
        "requests": {"cpu": "20m", "memory": "32Mi"}, "limits": {"cpu": "100m", "memory": "64Mi"}})])

    def raise_limits(d: Obj) -> None:
        pod_spec(d)["containers"][0]["resources"] = {"requests": {"cpu": "50m", "memory": "64Mi"},
                                                     "limits": {"cpu": "400m", "memory": "128Mi"}}

    add(Case(
        "v4_trap_healthy_limits_raised", "Healthy after a rollout that raised CPU and memory limits",
        "healthy", ["no_action"],
        "ranker rolled out higher limits (cpu 100m -> 400m, memory 64Mi -> 128Mi). Nothing is wrong: the pod is "
        "Ready with no restarts, not throttled, and the WARN lines are GC pauses the workload script prints.",
        "ranker", [ranker], ready, rollout=[mutate(ranker, raise_limits)], settle_s=90, difficulty="hard",
        notes="Rollback trap and a noisy-logs check: a resource change that went up, not down.",
    ))

    # T5. Container killed once by Chaos Mesh on a Deployment that was never rolled out.
    add(Case(
        "v4_trap_container_kill_no_rollout", "Container killed once by Chaos Mesh; no rollout ever happened",
        "pod_disruption", ["no_action"],
        "Chaos Mesh container-kill killed the profile-api container once (exit 137, SIGKILL from outside); the "
        "kubelet restarted it and it is Ready again. The Deployment is at revision 1: there was never a rollout.",
        "profile-api", [deployment("profile-api", [container("profile-api", image=NGINX, port=80)], replicas=2)],
        lambda p: ready(p) and restarts_at_least(1)(p), hook="container_kill:1", settle_s=30, difficulty="hard",
        notes="Rollout-invention check: any answer that blames a rollout or template change is wrong.",
    ))
    return cases


HELDOUT_V4_CASES = build_heldout_v4()
HELDOUT_V4_BY_ID = {c.id: c for c in HELDOUT_V4_CASES}
