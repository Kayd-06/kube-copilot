"use client";

import type { AnomalyScore, PodSummary, WorkloadDisruption } from "@/lib/types";
import { AlertTriangle, Flame, Layers, Radar } from "lucide-react";

type KpiStripProps = {
  pods: PodSummary[];
  anomalies: AnomalyScore[];
  disruptions: WorkloadDisruption[];
  loading: boolean;
  anomaliesLoading: boolean;
};

export function KpiStrip({
  pods,
  anomalies,
  disruptions,
  loading,
  anomaliesLoading,
}: KpiStripProps) {
  const flaggedCount = anomalies.filter((a) => a.is_anomaly).length;
  const affectedNamespaces = new Set<string>();
  for (const p of pods) affectedNamespaces.add(p.namespace);
  for (const d of disruptions) affectedNamespaces.add(d.namespace);

  const crashCount = pods.filter((p) => /crash|error|fail/i.test(p.reason || "")).length;
  const imageCount = pods.filter((p) => /image|pull/i.test(p.reason || "")).length;
  const oomCount = pods.filter((p) => /oom/i.test(p.reason || "")).length;
  const totalRestarts = pods.reduce((sum, p) => sum + (p.restart_count || 0), 0);

  const flaggedRatio = anomalies.length > 0 ? Math.round((flaggedCount / anomalies.length) * 100) : 0;

  return (
    <section
      aria-label="Cluster overview metrics"
      className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4"
    >
      {/* Unhealthy Pods */}
      <div className="relative overflow-hidden rounded-xl border border-[#e4e4dd] bg-white p-4 shadow-2xs transition hover:border-[#cfcfc5]">
        <div className="flex items-center justify-between">
          <span className="font-mono text-xs font-medium uppercase tracking-wider text-[#767d8d]">
            Unhealthy pods
          </span>
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-rose-50 text-rose-600">
            <AlertTriangle className="h-3.5 w-3.5" />
          </span>
        </div>
        <div className="mt-2 flex items-baseline gap-2.5">
          <span className="font-mono text-2xl font-semibold tracking-tight text-[#141518] tabular-nums">
            {loading ? "—" : pods.length}
          </span>
          <span className="text-xs text-[#767d8d] tabular-nums">
            {totalRestarts > 0 ? `${totalRestarts} restarts on these pods` : "Active incidents"}
          </span>
        </div>
        <div className="mt-3 flex flex-wrap gap-1.5 text-xs">
          {crashCount > 0 && (
            <span className="rounded bg-rose-50 px-1.5 py-0.5 font-mono text-rose-700 ring-1 ring-rose-200/80">
              {crashCount} crash
            </span>
          )}
          {imageCount > 0 && (
            <span className="rounded bg-violet-50 px-1.5 py-0.5 font-mono text-violet-700 ring-1 ring-violet-200/80">
              {imageCount} image
            </span>
          )}
          {oomCount > 0 && (
            <span className="rounded bg-amber-50 px-1.5 py-0.5 font-mono text-amber-700 ring-1 ring-amber-200/80">
              {oomCount} oom
            </span>
          )}
          {!loading && pods.length === 0 && (
            <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-mono text-emerald-700 ring-1 ring-emerald-200/80">
              all pods healthy
            </span>
          )}
        </div>
      </div>

      {/* Flagged Anomalies */}
      <div className="relative overflow-hidden rounded-xl border border-[#e4e4dd] bg-white p-4 shadow-2xs transition hover:border-[#cfcfc5]">
        <div className="flex items-center justify-between">
          <span className="font-mono text-xs font-medium uppercase tracking-wider text-[#767d8d]">
            Flagged anomalies
          </span>
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-50 text-amber-600">
            <Radar className="h-3.5 w-3.5" />
          </span>
        </div>
        <div className="mt-2 flex items-baseline gap-2.5">
          <span className="font-mono text-2xl font-semibold tracking-tight text-[#141518] tabular-nums">
            {anomaliesLoading ? "—" : flaggedCount}
          </span>
          <span className="text-xs text-[#767d8d] tabular-nums">
            of {anomaliesLoading ? "—" : anomalies.length} scored
          </span>
        </div>
        <div className="mt-3">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#efefea]">
            <div
              className={`h-full rounded-full transition-all duration-500 ${
                flaggedCount > 0 ? "bg-amber-500" : "bg-emerald-500"
              }`}
              style={{ width: `${anomaliesLoading ? 0 : flaggedRatio}%` }}
            />
          </div>
          <p className="mt-1.5 font-mono text-[11.5px] text-[#767d8d]">
            Isolation Forest · CPU, memory &amp; restarts
          </p>
        </div>
      </div>

      {/* Workload Disruptions */}
      <div className="relative overflow-hidden rounded-xl border border-[#e4e4dd] bg-white p-4 shadow-2xs transition hover:border-[#cfcfc5]">
        <div className="flex items-center justify-between">
          <span className="font-mono text-xs font-medium uppercase tracking-wider text-[#767d8d]">
            Workload disruptions
          </span>
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-orange-50 text-orange-600">
            <Flame className="h-3.5 w-3.5" />
          </span>
        </div>
        <div className="mt-2 flex items-baseline gap-2.5">
          <span className="font-mono text-2xl font-semibold tracking-tight text-[#141518] tabular-nums">
            {anomaliesLoading ? "—" : disruptions.length}
          </span>
          <span className="text-xs text-[#767d8d]">affected workloads</span>
        </div>
        <div className="mt-3 flex flex-wrap gap-1">
          {disruptions.length > 0 ? (
            <>
              {disruptions.slice(0, 4).map((d) => (
                <span
                  key={`${d.namespace}/${d.workload}`}
                  className="rounded bg-orange-50 px-1.5 py-0.5 font-mono text-xs text-orange-800 ring-1 ring-orange-200/80"
                >
                  {d.workload}
                </span>
              ))}
              {disruptions.length > 4 && (
                <span
                  className="rounded bg-[#efefea] px-1.5 py-0.5 font-mono text-xs text-[#4e5463]"
                  title={disruptions
                    .slice(4)
                    .map((d) => d.workload)
                    .join(", ")}
                >
                  +{disruptions.length - 4} more
                </span>
              )}
            </>
          ) : (
            <span className="text-xs text-[#5f6675]">No recent replica dips or kills</span>
          )}
        </div>
      </div>

      {/* Affected Namespaces */}
      <div className="relative overflow-hidden rounded-xl border border-[#e4e4dd] bg-white p-4 shadow-2xs transition hover:border-[#cfcfc5]">
        <div className="flex items-center justify-between">
          <span className="font-mono text-xs font-medium uppercase tracking-wider text-[#767d8d]">
            Affected namespaces
          </span>
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
            <Layers className="h-3.5 w-3.5" />
          </span>
        </div>
        <div className="mt-2 flex items-baseline gap-2.5">
          <span className="font-mono text-2xl font-semibold tracking-tight text-[#141518] tabular-nums">
            {loading ? "—" : affectedNamespaces.size}
          </span>
          <span className="text-xs text-[#767d8d]">with active alerts</span>
        </div>
        <div className="mt-3 flex flex-wrap gap-1">
          {Array.from(affectedNamespaces)
            .slice(0, 3)
            .map((ns) => (
              <span
                key={ns}
                className="rounded bg-[#efefea] px-1.5 py-0.5 font-mono text-xs text-[#4e5463]"
              >
                {ns}
              </span>
            ))}
          {!loading && affectedNamespaces.size === 0 && (
            <span className="text-xs text-[#767d8d]">None</span>
          )}
        </div>
      </div>
    </section>
  );
}
