"""FastAPI dependencies. Tests override these to inject mocks."""

from functools import lru_cache

from app.actions.auth import ApproverAuth
from app.actions.cluster import ActionsCluster
from app.actions.coordination import KubernetesActionStore, LeaseLock, SharedLoginThrottle
from app.actions.proposer import ActionProposer
from app.actions.service import ActionService
from app.actions.store import ActionStore
from app.config import Settings, get_settings
from app.anomaly.lifecycle import LifecycleDetector
from app.anomaly.scorer import AnomalyScorer
from app.k8s_client import K8sClient
from app.llm_explainer import LLMExplainer
from app.metrics.prometheus import PrometheusClient
from app.rag.embeddings import Embedder, build_embedder
from app.rag.retriever import Retriever
from app.rag.store import KnowledgeStore


@lru_cache
def get_k8s_client() -> K8sClient:
    return K8sClient(settings=get_settings())


@lru_cache
def get_llm_explainer() -> LLMExplainer:
    return LLMExplainer(settings=get_settings())


@lru_cache
def get_embedder() -> Embedder:
    return build_embedder(get_settings())


@lru_cache
def get_knowledge_store() -> KnowledgeStore:
    return KnowledgeStore(settings=get_settings(), embedder=get_embedder())


@lru_cache
def get_retriever() -> Retriever:
    return Retriever(store=get_knowledge_store(), settings=get_settings())


@lru_cache
def get_prometheus_client() -> PrometheusClient:
    return PrometheusClient(settings=get_settings())


@lru_cache
def get_anomaly_scorer() -> AnomalyScorer:
    return AnomalyScorer(settings=get_settings())


@lru_cache
def get_lifecycle_detector() -> LifecycleDetector:
    return LifecycleDetector(get_k8s_client(), settings=get_settings())


def _action_store(settings: Settings):
    if settings.shared_actions_store():
        return KubernetesActionStore(
            get_k8s_client(), settings.resolved_coordination_namespace(), settings.actions_coordination_prefix
        )
    return ActionStore(settings.resolved_actions_audit_path())


def _decision_lock(settings: Settings):
    if settings.shared_actions_store():
        return LeaseLock(
            get_k8s_client(),
            settings.resolved_coordination_namespace(),
            f"{settings.actions_coordination_prefix}-actions-lock",
            ttl_seconds=settings.actions_lock_ttl_seconds,
            wait_seconds=settings.actions_lock_wait_seconds,
        )
    return None  # ActionService uses its own thread lock


@lru_cache
def get_action_service() -> ActionService:
    settings = get_settings()
    return ActionService(
        settings=settings,
        cluster=ActionsCluster(get_k8s_client()),
        proposer=ActionProposer(settings=settings),
        store=_action_store(settings),
        decision_lock=_decision_lock(settings),
        k8s=get_k8s_client(),
        lifecycle=get_lifecycle_detector(),
        scorer=get_anomaly_scorer(),
        prometheus=get_prometheus_client(),
    )


@lru_cache
def get_approver_auth() -> ApproverAuth:
    settings = get_settings()
    auth = ApproverAuth(settings)
    if settings.shared_actions_store():
        auth.shared_throttle = SharedLoginThrottle(
            get_k8s_client(),
            settings.resolved_coordination_namespace(),
            settings.actions_coordination_prefix,
            settings.actions_auth_max_login_failures,
            settings.actions_auth_login_window_seconds,
        )
    return auth


def clear_caches() -> None:
    """Drop cached settings and clients. Useful in tests."""
    get_settings.cache_clear()
    get_k8s_client.cache_clear()
    get_llm_explainer.cache_clear()
    get_embedder.cache_clear()
    get_knowledge_store.cache_clear()
    get_retriever.cache_clear()
    get_prometheus_client.cache_clear()
    get_anomaly_scorer.cache_clear()
    get_lifecycle_detector.cache_clear()
    get_action_service.cache_clear()
    get_approver_auth.cache_clear()


def settings() -> Settings:
    return get_settings()
