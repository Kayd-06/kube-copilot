"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  BookmarkCheck,
  BookmarkPlus,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  Flame,
  Radar,
  Search,
  Sparkles,
  Terminal,
  X,
} from "lucide-react";
import { diagnosePodStream, fetchAnomalies, fetchUnhealthyPods, saveIncident } from "@/lib/api";
import type {
  AnomalyScore,
  Citation,
  DiagnoseResponse,
  Diagnosis,
  LifecycleSignal,
  PodSummary,
  WorkloadDisruption,
} from "@/lib/types";
import { AppShell } from "@/components/AppShell";
import { ClusterTopology3D } from "@/components/ClusterTopology3D";
import { KpiStrip } from "@/components/KpiStrip";
import { SafeActionsPanel } from "@/components/SafeActions";
import { SparklineChart } from "@/components/SparklineChart";

function reasonTone(reason: string | null): string {
  const value = (reason || "").toLowerCase();
  if (value.includes("oom")) return "bg-amber-50 text-amber-800 ring-amber-200";
  if (value.includes("image") || value.includes("pull"))
    return "bg-violet-50 text-violet-700 ring-violet-200";
  if (value.includes("crash") || value.includes("error") || value.includes("fail"))
    return "bg-rose-50 text-rose-700 ring-rose-200";
  if (value.includes("pending") || value.includes("schedul"))
    return "bg-orange-50 text-orange-800 ring-orange-200";
  return "bg-blue-50 text-blue-700 ring-blue-200";
}

function scoreTone(score: number, isAnomaly: boolean): string {
  if (isAnomaly || score >= 0.5) return "bg-rose-50 text-rose-700 ring-rose-200";
  if (score >= 0.35) return "bg-amber-50 text-amber-800 ring-amber-200";
  return "bg-emerald-50 text-emerald-700 ring-emerald-200";
}

function podKey(pod: { namespace: string; name: string }): string {
  return `${pod.namespace}/${pod.name}`;
}

function podFromAnomaly(item: AnomalyScore): PodSummary {
  const last = item.series[item.series.length - 1];
  return {
    name: item.name,
    namespace: item.namespace,
    phase: "Running",
    reason: item.is_anomaly ? "Anomaly" : null,
    message: null,
    restart_count: last ? Math.round(last.restarts) : 0,
    ready: !item.is_anomaly,
    created_at: null,
    node: null,
    qos_class: null,
    containers: [],
  };
}

function signalLabel(signal: LifecycleSignal): string {
  return signal.kind.replace(/^event:/, "").replace(/_/g, " ");
}

function ConfidenceBar({ value }: { value: number }) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
  const barColor =
    pct >= 80 ? "bg-emerald-500" : pct >= 55 ? "bg-amber-500" : "bg-rose-500";
  return (
    <div className="flex items-center gap-2.5">
      <span className="font-mono text-[11.5px] uppercase tracking-wider text-[#767d8d]">
        Confidence
      </span>
      <div className="h-1.5 w-24 overflow-hidden rounded-full bg-[#e4e4dd]">
        <div
          className={`h-full rounded-full transition-all duration-500 ${barColor}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className="font-mono text-xs font-semibold text-[#141518] tabular-nums">{pct}%</span>
    </div>
  );
}

export default function HomePage() {
  const [pods, setPods] = useState<PodSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [anomalies, setAnomalies] = useState<AnomalyScore[]>([]);
  const [disruptions, setDisruptions] = useState<WorkloadDisruption[]>([]);
  const [anomalyError, setAnomalyError] = useState<string | null>(null);
  const [anomaliesLoading, setAnomaliesLoading] = useState(true);
  const [diagnosisAnomaly, setDiagnosisAnomaly] = useState<AnomalyScore | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [diagnosing, setDiagnosing] = useState(false);
  const [result, setResult] = useState<DiagnoseResponse | null>(null);
  const [diagError, setDiagError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [liveText, setLiveText] = useState("");
  const [citations, setCitations] = useState<Citation[]>([]);
  const [knowledgeUnavailable, setKnowledgeUnavailable] = useState(false);
  const [savingIncident, setSavingIncident] = useState(false);
  const [incidentSaved, setIncidentSaved] = useState(false);
  const [incidentError, setIncidentError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Interactive workbench UI state
  const [activeTab, setActiveTab] = useState<"pods" | "anomalies" | "disruptions">("pods");
  const [activeNamespace, setActiveNamespace] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [showTopology, setShowTopology] = useState(true);
  const [expandedPod, setExpandedPod] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const inspectorRef = useRef<HTMLElement | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setListError(null);
    setAnomaliesLoading(true);
    setAnomalyError(null);
    try {
      const data = await fetchUnhealthyPods();
      setPods(data.pods);
    } catch (err) {
      setListError(err instanceof Error ? err.message : "Failed to load pods");
      setPods([]);
    } finally {
      setLoading(false);
    }
    try {
      const data = await fetchAnomalies();
      setAnomalies(data.pods);
      setDisruptions(data.disruptions ?? []);
    } catch (err) {
      setAnomalyError(err instanceof Error ? err.message : "Failed to load anomalies");
      setAnomalies([]);
      setDisruptions([]);
    } finally {
      setAnomaliesLoading(false);
      setLastUpdated(
        new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
      );
    }
  }, []);

  useEffect(() => {
    void load();
    return () => abortRef.current?.abort();
  }, [load]);

  // Keyboard shortcuts: '/' focuses search, 'r' refreshes
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const isInput = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
      if (isInput) {
        if (e.key === "Escape") (e.target as HTMLElement).blur();
        return;
      }
      if (e.key === "/") {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === "r" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        void load();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [load]);

  const onDiagnose = async (pod: PodSummary) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setSelectedKey(podKey(pod));
    setDiagnosing(true);
    setDiagError(null);
    setResult(null);
    setLiveText("");
    setCitations([]);
    setKnowledgeUnavailable(false);
    setIncidentSaved(false);
    setIncidentError(null);
    setDiagnosisAnomaly(null);

    let nextDiagnosis: Diagnosis | null = null;
    let nextPod = pod;
    let nextEvents: DiagnoseResponse["events"] = [];
    let nextLogs: DiagnoseResponse["logs"] = { current: "", previous: null, container: null };
    let nextCitations: Citation[] = [];
    let nextUnavailable = false;

    try {
      await diagnosePodStream(
        pod.namespace,
        pod.name,
        {
          onContext: (data) => {
            nextPod = data.pod;
            nextEvents = data.events;
            nextLogs = data.logs;
            if (data.anomaly) setDiagnosisAnomaly(data.anomaly);
          },
          onCitations: (data) => {
            nextCitations = data.citations || [];
            nextUnavailable = Boolean(data.knowledge_unavailable);
            setCitations(nextCitations);
            setKnowledgeUnavailable(nextUnavailable);
          },
          onToken: (text) => {
            setLiveText((current) => current + text);
          },
          onDiagnosis: (data) => {
            nextDiagnosis = data;
          },
          onWarning: (detail) => {
            // The stream also warns when the anomaly score is unavailable; only a
            // knowledge-store warning means the diagnosis ran without runbooks.
            if (/knowledge store|rag is disabled/i.test(detail)) {
              nextUnavailable = true;
              setKnowledgeUnavailable(true);
            }
          },
          onError: (detail) => {
            setDiagError(detail);
          },
        },
        controller.signal,
      );
      if (nextDiagnosis) {
        setResult({
          pod: nextPod,
          events: nextEvents,
          logs: nextLogs,
          diagnosis: nextDiagnosis,
          citations: nextCitations,
          knowledge_unavailable: nextUnavailable,
        });
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      setDiagError(err instanceof Error ? err.message : "Diagnosis failed");
    } finally {
      if (!controller.signal.aborted) setDiagnosing(false);
    }
  };

  const onSaveIncident = async () => {
    if (!result) return;
    setSavingIncident(true);
    setIncidentError(null);
    try {
      await saveIncident({
        pod_name: result.pod.name,
        namespace: result.pod.namespace,
        reason: result.pod.reason,
        root_cause: result.diagnosis.likely_root_cause,
        fix: result.diagnosis.suggested_fix,
      });
      setIncidentSaved(true);
    } catch (err) {
      setIncidentError(err instanceof Error ? err.message : "Could not save the incident");
    } finally {
      setSavingIncident(false);
    }
  };

  const copyCommand = async (command: string) => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(command);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      // Clipboard may be unavailable over plain HTTP on some browsers.
    }
  };

  const selectedLabel = useMemo(() => selectedKey, [selectedKey]);
  const shownCitations = result?.citations?.length ? result.citations : citations;
  const flaggedCount = useMemo(
    () => anomalies.filter((item) => item.is_anomaly).length,
    [anomalies],
  );

  // Dynamic namespace filter options derived from loaded data
  const namespaces = useMemo(() => {
    const set = new Set<string>();
    for (const p of pods) set.add(p.namespace);
    for (const a of anomalies) set.add(a.namespace);
    for (const d of disruptions) set.add(d.namespace);
    return Array.from(set).sort();
  }, [pods, anomalies, disruptions]);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredPods = useMemo(() => {
    return pods.filter((p) => {
      if (activeNamespace !== "all" && p.namespace !== activeNamespace) return false;
      if (!normalizedQuery) return true;
      return (
        podKey(p).toLowerCase().includes(normalizedQuery) ||
        (p.reason || "").toLowerCase().includes(normalizedQuery) ||
        (p.phase || "").toLowerCase().includes(normalizedQuery) ||
        (p.node || "").toLowerCase().includes(normalizedQuery)
      );
    });
  }, [pods, activeNamespace, normalizedQuery]);

  const filteredAnomalies = useMemo(() => {
    return anomalies.filter((a) => {
      if (flaggedOnly && !a.is_anomaly) return false;
      if (activeNamespace !== "all" && a.namespace !== activeNamespace) return false;
      if (!normalizedQuery) return true;
      return (
        podKey(a).toLowerCase().includes(normalizedQuery) ||
        (a.contributing_features[0]?.name || "").toLowerCase().includes(normalizedQuery)
      );
    });
  }, [anomalies, flaggedOnly, activeNamespace, normalizedQuery]);

  const filteredDisruptions = useMemo(() => {
    return disruptions.filter((d) => {
      if (activeNamespace !== "all" && d.namespace !== activeNamespace) return false;
      if (!normalizedQuery) return true;
      return (
        `${d.namespace}/${d.workload}`.toLowerCase().includes(normalizedQuery) ||
        d.summary.toLowerCase().includes(normalizedQuery) ||
        d.pods.some((p) => p.toLowerCase().includes(normalizedQuery))
      );
    });
  }, [disruptions, activeNamespace, normalizedQuery]);

  return (
    <AppShell
      title="Incident Workbench"
      subtitle="Live cluster diagnostics, anomaly detection & gated remediation"
      unhealthyCount={pods.length}
      flaggedCount={flaggedCount}
      apiStatus={listError ? "error" : loading ? "loading" : "connected"}
      lastUpdated={lastUpdated}
      onRefresh={() => void load()}
      refreshing={loading || anomaliesLoading}
      headerRight={
        <div className="relative hidden sm:block">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#767d8d]" />
          <input
            ref={searchInputRef}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter pods, namespaces…"
            className="w-56 rounded-lg border border-[#d1d1c8] bg-white py-1.5 pl-8 pr-7 text-xs text-[#141518] placeholder:text-[#767d8d] transition focus:w-64 focus:border-blue-500 focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="Clear filter"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-[#767d8d] hover:text-[#141518]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      }
    >
      <div className="space-y-5 animate-fade-up">
        {/* 1. KPI Overview Strip */}
        <KpiStrip
          pods={pods}
          anomalies={anomalies}
          disruptions={disruptions}
          loading={loading}
          anomaliesLoading={anomaliesLoading}
        />

        {/* 2. Interactive 3D Cluster Topology + Active Disruptions Split */}
        <section id="topology" className="scroll-mt-20">
          <div className="mb-2 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-[#4e5463]">
                Cluster Spatial View
              </h2>
              <span className="text-xs text-[#767d8d]">
                Interactive 3D pod map synced with live filters
              </span>
            </div>
            <button
              type="button"
              onClick={() => setShowTopology((v) => !v)}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-[#4e5463] transition hover:bg-[#e9e9e2] hover:text-[#141518]"
            >
              {showTopology ? (
                <>
                  Collapse <ChevronUp className="h-3.5 w-3.5" />
                </>
              ) : (
                <>
                  Expand 3D Map <ChevronDown className="h-3.5 w-3.5" />
                </>
              )}
            </button>
          </div>

          {showTopology && (
            <div className="grid gap-4 xl:grid-cols-[minmax(0,1.7fr)_minmax(300px,0.7fr)]">
              <div className="h-[470px]">
                <ClusterTopology3D
                  pods={pods}
                  anomalies={anomalies}
                  disruptions={disruptions}
                  selectedKey={selectedLabel}
                  activeNamespace={activeNamespace}
                  searchQuery={searchQuery}
                  onSelectPod={(pod) => {
                    void onDiagnose(pod);
                    inspectorRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                  }}
                />
              </div>

              {/* Active Disruptions Feed beside 3D Map */}
              <div className="flex h-[345px] flex-col overflow-hidden rounded-xl border border-[#e4e4dd] bg-white shadow-2xs">
                <div className="flex items-center justify-between border-b border-[#e4e4dd] bg-[#fafaf8] px-4 py-2.5">
                  <div className="flex items-center gap-2">
                    <Flame className="h-3.5 w-3.5 text-orange-600" />
                    <h3 className="font-mono text-xs font-semibold uppercase tracking-wider text-[#141518]">
                      Workload Disruptions
                    </h3>
                  </div>
                  <span className="rounded bg-orange-50 px-1.5 py-0.5 font-mono text-[11.5px] font-medium text-orange-800 ring-1 ring-orange-200 tabular-nums">
                    {filteredDisruptions.length}
                  </span>
                </div>

                <div className="flex-1 overflow-y-auto p-3">
                  {anomaliesLoading && (
                    <p className="py-8 text-center text-xs text-[#767d8d]">
                      Reading Kubernetes lifecycle events…
                    </p>
                  )}
                  {!anomaliesLoading && filteredDisruptions.length === 0 && (
                    <div className="flex h-full flex-col items-center justify-center text-center">
                      <p className="text-xs font-medium text-[#4e5463]">No active disruptions</p>
                      <p className="mt-1 max-w-[220px] text-xs text-[#767d8d]">
                        Pod kills, replacements, and replica dips from K8s events appear here.
                      </p>
                    </div>
                  )}
                  {!anomaliesLoading && filteredDisruptions.length > 0 && (
                    <ul className="space-y-2">
                      {filteredDisruptions.map((item) => (
                        <li
                          key={`${item.namespace}/${item.workload}`}
                          className="rounded-lg border border-rose-200/80 bg-rose-50/40 p-2.5 transition hover:border-rose-300 hover:bg-rose-50/70"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <p className="truncate font-mono text-xs font-semibold text-[#141518]">
                              {item.namespace}/{item.workload}
                            </p>
                            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-rose-500" />
                          </div>
                          <p className="mt-1 text-xs leading-4 text-[#4e5463]">
                            {item.summary}
                          </p>
                          {item.pods.length > 0 && (
                            <p
                              title={item.pods.join(", ")}
                              className="mt-1 truncate font-mono text-[11.5px] leading-4 text-[#5f6675]"
                            >
                              pods: {item.pods.join(", ")}
                            </p>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          )}
        </section>

        {/* 3. Namespace Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by namespace">
            <span className="mr-1 font-mono text-[11.5px] font-medium uppercase tracking-wider text-[#767d8d]">
              Namespace
            </span>
            <button
              type="button"
              onClick={() => setActiveNamespace("all")}
              className={`rounded-md px-2.5 py-1 font-mono text-xs transition ${
                activeNamespace === "all"
                  ? "bg-[#141518] font-medium text-white"
                  : "border border-[#e4e4dd] bg-white text-[#4e5463] hover:border-[#cfcfc5] hover:text-[#141518]"
              }`}
            >
              all
            </button>
            {namespaces.map((ns) => (
              <button
                key={ns}
                type="button"
                onClick={() => setActiveNamespace(ns)}
                className={`rounded-md px-2.5 py-1 font-mono text-xs transition ${
                  activeNamespace === ns
                    ? "bg-[#141518] font-medium text-white"
                    : "border border-[#e4e4dd] bg-white text-[#4e5463] hover:border-[#cfcfc5] hover:text-[#141518]"
                }`}
              >
                {ns}
              </button>
            ))}
          </div>

          {/* Mobile search input */}
          <div className="relative w-full sm:hidden">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#767d8d]" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter pods, namespaces…"
              className="w-full rounded-lg border border-[#d1d1c8] bg-white py-1.5 pl-8 pr-3 text-xs text-[#141518]"
            />
          </div>
        </div>

        {/* 4. Primary Two-Column Incident Workbench */}
        <div
          id="workbench"
          className="grid scroll-mt-20 items-start gap-5 lg:grid-cols-[minmax(0,1.08fr)_minmax(0,0.92fr)]"
        >
          {/* Left Column: Tabbed Explorer (Unhealthy Pods / Anomalies / Disruptions) */}
          <section className="overflow-hidden rounded-xl border border-[#e4e4dd] bg-white shadow-2xs">
            {/* Segmented Tab Header */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e4e4dd] bg-[#fafaf8] px-4 py-2.5">
              <div className="flex items-center gap-1 rounded-lg border border-[#e4e4dd] bg-[#f5f5f2] p-0.5">
                <button
                  type="button"
                  onClick={() => setActiveTab("pods")}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                    activeTab === "pods"
                      ? "bg-white text-[#141518] shadow-2xs"
                      : "text-[#4e5463] hover:text-[#141518]"
                  }`}
                >
                  <AlertTriangle className="h-3.5 w-3.5 text-rose-600" />
                  Unhealthy pods
                  <span className="rounded bg-rose-50 px-1.5 py-0.5 font-mono text-[11.5px] text-rose-700 tabular-nums">
                    {filteredPods.length}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab("anomalies")}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                    activeTab === "anomalies"
                      ? "bg-white text-[#141518] shadow-2xs"
                      : "text-[#4e5463] hover:text-[#141518]"
                  }`}
                >
                  <Radar className="h-3.5 w-3.5 text-amber-600" />
                  Anomalies
                  <span className="rounded bg-amber-50 px-1.5 py-0.5 font-mono text-[11.5px] text-amber-800 tabular-nums">
                    {flaggedCount}/{anomalies.length}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab("disruptions")}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                    activeTab === "disruptions"
                      ? "bg-white text-[#141518] shadow-2xs"
                      : "text-[#4e5463] hover:text-[#141518]"
                  }`}
                >
                  <Flame className="h-3.5 w-3.5 text-orange-600" />
                  Disruptions
                  <span className="rounded bg-orange-50 px-1.5 py-0.5 font-mono text-[11.5px] text-orange-800 tabular-nums">
                    {filteredDisruptions.length}
                  </span>
                </button>
              </div>

              {activeTab === "anomalies" && (
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[#4e5463]">
                  <input
                    type="checkbox"
                    checked={flaggedOnly}
                    onChange={(e) => setFlaggedOnly(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-[#cfcfc5] accent-[#141518]"
                  />
                  Flagged only
                </label>
              )}
            </div>

            {/* TAB 1: Unhealthy Pods */}
            {activeTab === "pods" && (
              <div>
                {loading && (
                  <div className="space-y-3 p-5">
                    {[1, 2, 3].map((i) => (
                      <div key={i} className="h-14 animate-pulse rounded-lg bg-[#efefea]" />
                    ))}
                  </div>
                )}

                {!loading && listError && (
                  <div className="p-6 text-sm text-rose-800">
                    <div className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 p-4">
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                      <div>
                        <p className="font-semibold">Could not reach the API</p>
                        <p className="mt-1 text-xs text-rose-700">{listError}</p>
                        <p className="mt-2 text-xs text-[#4e5463]">
                          Is the backend running on{" "}
                          <code className="rounded bg-white px-1 py-0.5 font-mono">
                            http://localhost:8000
                          </code>
                          ? Start it with{" "}
                          <code className="rounded bg-white px-1 py-0.5 font-mono">
                            make backend-dev
                          </code>
                          .
                        </p>
                      </div>
                    </div>
                  </div>
                )}

                {!loading && !listError && filteredPods.length === 0 && (
                  <div className="px-6 py-12 text-center">
                    <p className="text-sm font-medium text-[#141518]">
                      {pods.length === 0
                        ? "No unhealthy pods right now"
                        : "No unhealthy pods match this filter"}
                    </p>
                    <p className="mt-1.5 text-xs text-[#767d8d]">
                      {pods.length === 0 ? (
                        <>
                          Run{" "}
                          <code className="rounded bg-[#efefea] px-1.5 py-0.5 font-mono text-[#141518]">
                            make demo-break
                          </code>{" "}
                          to deploy broken workloads in{" "}
                          <code className="font-mono">copilot-demo</code>.
                        </>
                      ) : (
                        "Clear your namespace or search filter to see all unhealthy pods."
                      )}
                    </p>
                  </div>
                )}

                {!loading && !listError && filteredPods.length > 0 && (
                  <ul className="divide-y divide-[#efefea]">
                    {filteredPods.map((pod) => {
                      const key = podKey(pod);
                      const active = key === selectedLabel;
                      const isExpanded = expandedPod === key;
                      return (
                        <li
                          key={key}
                          data-pod-row
                          className={`transition-colors ${
                            active
                              ? "bg-blue-50/55"
                              : "hover:bg-[#fafaf8]"
                          }`}
                        >
                          <div className="flex flex-wrap items-center gap-3 px-4 py-3.5">
                            <button
                              type="button"
                              onClick={() => setExpandedPod(isExpanded ? null : key)}
                              aria-label="Toggle pod details"
                              className="rounded p-1 text-[#767d8d] hover:bg-[#efefea] hover:text-[#141518]"
                            >
                              <ChevronRight
                                className={`h-3.5 w-3.5 transition-transform ${
                                  isExpanded ? "rotate-90" : ""
                                }`}
                              />
                            </button>

                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="truncate font-mono text-[13px] font-medium text-[#141518]">
                                  {pod.name}
                                </span>
                              </div>
                              <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-[#767d8d]">
                                <span className="font-mono text-xs text-[#4e5463]">
                                  {pod.namespace}
                                </span>
                                <span>·</span>
                                <span>{pod.phase}</span>
                                {pod.restart_count > 0 && (
                                  <span className="whitespace-nowrap">
                                    <span className="mr-2">·</span>
                                    <span className="font-mono text-rose-700 tabular-nums">
                                      {pod.restart_count} restarts
                                    </span>
                                  </span>
                                )}
                                {pod.node && (
                                  <span className="whitespace-nowrap">
                                    <span className="mr-2">·</span>
                                    <span className="font-mono text-xs">node {pod.node}</span>
                                  </span>
                                )}
                              </p>
                            </div>

                            <span
                              className={`rounded-md px-2 py-0.5 font-mono text-xs font-medium ring-1 ${reasonTone(pod.reason)}`}
                            >
                              {pod.reason || pod.phase}
                            </span>

                            <button
                              type="button"
                              disabled={diagnosing && active}
                              onClick={() => void onDiagnose(pod)}
                              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition disabled:opacity-60 ${
                                active
                                  ? "bg-blue-600 text-white shadow-2xs"
                                  : "bg-[#141518] text-white hover:bg-[#2a2d35]"
                              }`}
                            >
                              <Sparkles className="h-3 w-3" />
                              {diagnosing && active ? "Diagnosing…" : "Diagnose"}
                            </button>
                          </div>

                          {isExpanded && (
                            <div className="border-t border-[#efefea] bg-[#fafaf8] px-11 py-3 text-xs text-[#4e5463]">
                              {pod.message ? (
                                <p className="font-mono text-xs leading-5 text-[#141518]">
                                  {pod.message}
                                </p>
                              ) : (
                                <p className="text-[#767d8d]">No pod status message reported.</p>
                              )}
                              {pod.containers && pod.containers.length > 0 && (
                                <div className="mt-2 flex flex-wrap gap-2">
                                  {pod.containers.map((c) => (
                                    <span
                                      key={c.name}
                                      className="rounded border border-[#e4e4dd] bg-white px-2 py-0.5 font-mono text-[11.5px] text-[#4e5463]"
                                    >
                                      {c.name}: {c.state} ({c.restart_count} restarts)
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}

            {/* TAB 2: Metric Anomalies */}
            {activeTab === "anomalies" && (
              <div>
                {anomaliesLoading && (
                  <p className="px-5 py-10 text-sm text-[#767d8d]">Scoring recent pod metrics…</p>
                )}

                {!anomaliesLoading && anomalyError && (
                  <div className="p-5">
                    <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
                      <p className="font-semibold">Anomaly scores unavailable</p>
                      <p className="mt-1">{anomalyError}</p>
                      <p className="mt-2 text-amber-800/80">
                        Train a model with <code className="font-mono">make train</code>, start
                        Prometheus with <code className="font-mono">make metrics-up</code>, then{" "}
                        <code className="font-mono">make metrics-forward</code>. Diagnose still
                        works without this panel.
                      </p>
                    </div>
                  </div>
                )}

                {!anomaliesLoading && !anomalyError && filteredAnomalies.length === 0 && (
                  <p className="px-5 py-10 text-center text-sm text-[#767d8d]">
                    {anomalies.length === 0
                      ? "No pod metric series yet. Wait about a minute after metrics-up for the first scrapes."
                      : "No anomalies match the current filter."}
                  </p>
                )}

                {!anomaliesLoading && !anomalyError && filteredAnomalies.length > 0 && (
                  <ul className="divide-y divide-[#efefea]">
                    {filteredAnomalies.map((item) => {
                      const key = podKey(item);
                      const active = key === selectedLabel;
                      const top = item.contributing_features[0];
                      const lastSignal =
                        item.lifecycle_signals?.[item.lifecycle_signals.length - 1];
                      return (
                        <li
                          key={key}
                          data-pod-row
                          className={`flex flex-wrap items-center gap-3 px-4 py-3 transition-colors ${
                            active ? "bg-blue-50/55" : "hover:bg-[#fafaf8]"
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-mono text-[13px] font-medium text-[#141518]">
                              {item.name}
                            </p>
                            <p className="mt-0.5 truncate text-xs text-[#767d8d]">
                              <span className="font-mono text-xs text-[#4e5463]">
                                {item.namespace}
                              </span>
                              {" · "}
                              {lastSignal
                                ? `${signalLabel(lastSignal)}${lastSignal.pod ? ` (${lastSignal.pod})` : ""}`
                                : top
                                  ? `${top.name} ${top.direction} (z=${top.zscore.toFixed(1)})`
                                  : item.warning || "No standout feature"}
                            </p>
                          </div>

                          <SparklineChart series={item.series} flagged={item.is_anomaly} />

                          <span
                            className={`rounded-md px-2 py-0.5 font-mono text-xs font-medium ring-1 tabular-nums ${scoreTone(item.score, item.is_anomaly)}`}
                          >
                            {item.is_anomaly ? "flagged" : "ok"} · {item.score.toFixed(2)}
                          </span>

                          <button
                            type="button"
                            disabled={diagnosing && active}
                            onClick={() => void onDiagnose(podFromAnomaly(item))}
                            className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-60 ${
                              active
                                ? "border-blue-600 bg-blue-600 text-white"
                                : "border-[#d1d1c8] bg-white text-[#141518] hover:border-[#141518] hover:bg-[#141518] hover:text-white"
                            }`}
                          >
                            {diagnosing && active ? "Diagnosing…" : "Diagnose"}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}

            {/* TAB 3: Disruptions */}
            {activeTab === "disruptions" && (
              <div className="p-4">
                {filteredDisruptions.length === 0 ? (
                  <p className="py-10 text-center text-sm text-[#767d8d]">
                    No workload disruptions matching this filter.
                  </p>
                ) : (
                  <ul className="space-y-2.5">
                    {filteredDisruptions.map((item) => (
                      <li
                        key={`${item.namespace}/${item.workload}`}
                        className="rounded-xl border border-rose-200/80 bg-rose-50/40 p-3.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <p className="font-mono text-sm font-semibold text-[#141518]">
                            {item.namespace}/{item.workload}
                          </p>
                          <span className="rounded bg-rose-100 px-2 py-0.5 font-mono text-[11.5px] font-medium text-rose-800">
                            disrupted
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-[#4e5463]">{item.summary}</p>
                        {item.pods.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {item.pods.map((p) => (
                              <span
                                key={p}
                                className="rounded border border-rose-200 bg-white px-2 py-0.5 font-mono text-[11.5px] text-[#4e5463]"
                              >
                                {p}
                              </span>
                            ))}
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </section>

          {/* Right Column: Sticky Diagnosis & Safe Remediation Inspector */}
          <section
            id="inspector"
            ref={inspectorRef}
            className="scroll-mt-20 overflow-hidden rounded-xl border border-[#e4e4dd] bg-white shadow-2xs lg:sticky lg:top-20"
          >
            <div className="flex items-center justify-between border-b border-[#e4e4dd] bg-[#fafaf8] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Terminal className="h-4 w-4 text-[#141518]" />
                <h2 className="whitespace-nowrap text-sm font-semibold text-[#141518]">Diagnosis &amp; Remediation</h2>
              </div>
            </div>

            <div className="max-h-[calc(100vh-8.5rem)] overflow-y-auto px-5 py-5">
              {/* Empty state */}
              {!selectedKey && !diagnosing && !result && !diagError && (
                <div className="space-y-5 py-4">
                  <div>
                    <p className="text-sm font-medium text-[#141518]">
                      Select any pod to stream a root-cause diagnosis
                    </p>
                    <p className="mt-1 text-xs leading-5 text-[#767d8d]">
                      Click a pod in the 3D cluster map or press Diagnose on a pod. Kube
                      Copilot collects container logs and events, retrieves matching runbooks, and
                      proposes policy-checked safe remediations.
                    </p>
                  </div>

                  {pods.length > 0 && (
                    <div className="rounded-xl border border-[#e4e4dd] bg-[#fafaf8] p-3.5">
                      <p className="mb-2 font-mono text-[11.5px] font-semibold uppercase tracking-wider text-[#767d8d]">
                        Quick diagnose unhealthy pods
                      </p>
                      <div className="flex flex-wrap gap-2">
                        {pods.slice(0, 4).map((p) => (
                          <button
                            key={podKey(p)}
                            type="button"
                            onClick={() => void onDiagnose(p)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[#d1d1c8] bg-white px-2.5 py-1.5 font-mono text-xs text-[#141518] shadow-2xs transition hover:border-[#141518] hover:bg-[#141518] hover:text-white"
                          >
                            <span className="h-1.5 w-1.5 rounded-full bg-rose-500" />
                            {p.name.split("-").slice(0, 2).join("-")}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <ol className="grid grid-cols-3 gap-2.5 border-t border-[#efefea] pt-4 text-xs text-[#4e5463]">
                    <li className="rounded-lg bg-[#fafaf8] p-2.5">
                      <span className="font-mono text-[11.5px] font-semibold text-[#767d8d]">01</span>
                      <p className="mt-0.5 font-medium text-[#141518]">Gather evidence</p>
                      <p className="mt-0.5 text-[#767d8d]">Logs, events &amp; anomaly scores</p>
                    </li>
                    <li className="rounded-lg bg-[#fafaf8] p-2.5">
                      <span className="font-mono text-[11.5px] font-semibold text-[#767d8d]">02</span>
                      <p className="mt-0.5 font-medium text-[#141518]">Cite runbooks</p>
                      <p className="mt-0.5 text-[#767d8d]">Qdrant RAG + past incidents</p>
                    </li>
                    <li className="rounded-lg bg-[#fafaf8] p-2.5">
                      <span className="font-mono text-[11.5px] font-semibold text-[#767d8d]">03</span>
                      <p className="mt-0.5 font-medium text-[#141518]">Safe action</p>
                      <p className="mt-0.5 text-[#767d8d]">Dry-run diff &amp; approval</p>
                    </li>
                  </ol>
                </div>
              )}

              {/* Streaming State */}
              {diagnosing && (
                <div className="space-y-3">
                  <div className="flex items-center gap-2.5 rounded-lg border border-blue-200 bg-blue-50/70 px-3.5 py-2.5 text-xs text-blue-950">
                    <span className="h-2 w-2 animate-pulse rounded-full bg-blue-600" />
                    <span>
                      Collecting pod logs and events, retrieving runbooks, and streaming diagnosis…
                    </span>
                  </div>
                  {liveText ? (
                    <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-xl border border-[#252d3d] bg-[#0e1117] px-3.5 py-3 font-mono text-xs leading-5 text-emerald-200">
                      {liveText}
                    </pre>
                  ) : (
                    <div className="rounded-xl border border-[#e4e4dd] bg-[#fafaf8] px-4 py-8 text-center font-mono text-xs text-[#767d8d]">
                      Waiting for the first model tokens…
                    </div>
                  )}
                </div>
              )}

              {/* Error State */}
              {diagError && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
                  {diagError}
                </div>
              )}

              {/* Completed Diagnosis */}
              {result && !diagnosing && (
                <div className="space-y-5 animate-fade-up">
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#e4e4dd] bg-[#fafaf8] px-3.5 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate font-mono text-xs font-semibold text-[#141518]">
                        {result.pod.namespace}/{result.pod.name}
                      </p>
                      <p className="text-xs text-[#767d8d]">
                        {result.pod.reason || result.pod.phase}
                        {result.pod.restart_count > 0
                          ? ` · ${result.pod.restart_count} restarts`
                          : ""}
                      </p>
                    </div>
                    <ConfidenceBar value={result.diagnosis.confidence} />
                  </div>

                  {(knowledgeUnavailable || result.knowledge_unavailable) && (
                    <p className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
                      Knowledge store was unavailable. This diagnosis was made from pod evidence
                      only, without runbook citations. Start Qdrant with{" "}
                      <code className="font-mono">make qdrant-up</code> and ingest runbooks with{" "}
                      <code className="font-mono">make ingest</code>.
                    </p>
                  )}

                  <Block title="Summary" body={result.diagnosis.summary} />
                  <Block title="Likely root cause" body={result.diagnosis.likely_root_cause} />

                  {(diagnosisAnomaly || result.anomaly) && (
                    <AnomalyDetails item={(result.anomaly || diagnosisAnomaly)!} />
                  )}

                  <Block title="Suggested fix" body={result.diagnosis.suggested_fix} />

                  {/* kubectl Commands Terminal */}
                  <div>
                    <h3 className="mb-2 font-mono text-[11.5px] font-semibold uppercase tracking-wider text-[#767d8d]">
                      kubectl commands
                    </h3>
                    <ul className="space-y-1.5">
                      {result.diagnosis.kubectl_commands.map((command) => (
                        <li key={command}>
                          <button
                            type="button"
                            onClick={() => void copyCommand(command)}
                            className="group flex w-full items-center justify-between gap-3 rounded-lg border border-[#252d3d] bg-[#0e1117] px-3 py-2 text-left font-mono text-xs text-slate-100 transition hover:border-slate-500"
                            title="Copy to clipboard"
                          >
                            <span className="min-w-0 flex-1 break-all">
                              <span className="mr-2 select-none text-emerald-400">$</span>
                              {command}
                            </span>
                            <span className="shrink-0 text-slate-400 group-hover:text-white">
                              {copied === command ? (
                                <Check className="h-3.5 w-3.5 text-emerald-400" />
                              ) : (
                                <Copy className="h-3.5 w-3.5" />
                              )}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <CitationsList citations={shownCitations} />

                  <SafeActionsPanel namespace={result.pod.namespace} pod={result.pod.name} />

                  {/* Incident Memory Action */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#efefea] pt-4">
                    <button
                      type="button"
                      onClick={() => void onSaveIncident()}
                      disabled={savingIncident || incidentSaved}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#d1d1c8] bg-white px-3 py-1.5 text-xs font-medium text-[#141518] transition hover:bg-[#f5f5f2] disabled:opacity-60"
                    >
                      {incidentSaved ? (
                        <>
                          <BookmarkCheck className="h-3.5 w-3.5 text-emerald-600" />
                          Saved to incident memory
                        </>
                      ) : savingIncident ? (
                        "Saving…"
                      ) : (
                        <>
                          <BookmarkPlus className="h-3.5 w-3.5 text-[#4e5463]" />
                          Save as resolved incident
                        </>
                      )}
                    </button>
                    {incidentError && (
                      <p className="text-xs font-medium text-rose-600">{incidentError}</p>
                    )}
                  </div>

                  {result.logs.previous && (
                    <details className="overflow-hidden rounded-xl border border-[#252d3d] bg-[#0e1117]">
                      <summary className="cursor-pointer px-3.5 py-2.5 font-mono text-xs text-slate-300 hover:text-white">
                        Previous container logs
                      </summary>
                      <pre className="max-h-52 overflow-auto whitespace-pre-wrap border-t border-white/10 px-3.5 py-3 font-mono text-xs leading-5 text-slate-300">
                        {result.logs.previous}
                      </pre>
                    </details>
                  )}
                </div>
              )}
            </div>
          </section>
        </div>
      </div>
    </AppShell>
  );
}

function Block({ title, body }: { title: string; body: string }) {
  return (
    <div>
      <h3 className="mb-1 font-mono text-[11.5px] font-semibold uppercase tracking-wider text-[#767d8d]">
        {title}
      </h3>
      <p className="text-[13px] leading-6 text-[#141518]">{body}</p>
    </div>
  );
}

function CitationsList({ citations }: { citations: Citation[] }) {
  if (!citations.length) {
    return (
      <div>
        <h3 className="mb-1 font-mono text-[11.5px] font-semibold uppercase tracking-wider text-[#767d8d]">
          Citations
        </h3>
        <p className="text-xs text-[#767d8d]">
          No runbook or incident matches were retrieved for this diagnosis.
        </p>
      </div>
    );
  }
  return (
    <div>
      <div className="mb-2 flex items-center gap-1.5">
        <BookOpen className="h-3.5 w-3.5 text-[#767d8d]" />
        <h3 className="font-mono text-[11.5px] font-semibold uppercase tracking-wider text-[#767d8d]">
          Runbook &amp; incident citations ({citations.length})
        </h3>
      </div>
      <ul className="space-y-1.5">
        {citations.map((citation, index) => (
          <li
            key={`${citation.source}-${citation.section}-${index}`}
            className="flex items-start justify-between gap-3 rounded-lg border border-[#e4e4dd] bg-[#fafaf8] px-3 py-2"
          >
            <div className="min-w-0">
              <p className="text-xs font-medium text-[#141518]">
                {citation.title}
                {citation.section && citation.section !== citation.title ? (
                  <span className="font-normal text-[#4e5463]"> — {citation.section}</span>
                ) : null}
              </p>
              <p className="mt-0.5 font-mono text-[11.5px] text-[#767d8d]">
                {citation.source}
                {citation.kind ? ` · ${citation.kind}` : ""}
              </p>
            </div>
            {typeof citation.score === "number" && (
              <span className="shrink-0 rounded bg-white px-1.5 py-0.5 font-mono text-[11.5px] text-[#4e5463] ring-1 ring-[#e4e4dd] tabular-nums">
                {citation.score.toFixed(2)}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function AnomalyDetails({ item }: { item: AnomalyScore }) {
  return (
    <div>
      <h3 className="mb-1.5 font-mono text-[11.5px] font-semibold uppercase tracking-wider text-[#767d8d]">
        Anomaly telemetry
      </h3>
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[#e4e4dd] bg-[#fafaf8] px-3.5 py-3">
        <span
          className={`rounded-md px-2 py-0.5 font-mono text-xs font-medium ring-1 tabular-nums ${scoreTone(item.score, item.is_anomaly)}`}
        >
          {item.is_anomaly ? "flagged" : "ok"} · {item.score.toFixed(2)}
        </span>
        <SparklineChart series={item.series} flagged={item.is_anomaly} />
        <ul className="min-w-0 flex-1 basis-56 space-y-0.5 text-xs text-[#4e5463]">
          {item.contributing_features.slice(0, 3).map((feat) => (
            <li key={feat.name} className="font-mono text-xs">
              {feat.name}: {feat.value.toFixed(2)} ({feat.direction}, z={feat.zscore.toFixed(1)})
            </li>
          ))}
          {(item.lifecycle_signals ?? []).slice(-3).map((signal) => (
            <li
              key={`${signal.kind}-${signal.at}-${signal.pod ?? ""}`}
              className="break-words text-xs text-rose-700"
            >
              {signalLabel(signal)}
              {signal.pod ? ` · ${signal.pod}` : ""}
              {signal.detail ? ` — ${signal.detail}` : ""}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
