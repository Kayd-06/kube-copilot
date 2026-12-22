"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity,
  Box,
  FileClock,
  Layers,
  RefreshCw,
  ShieldCheck,
  Terminal,
} from "lucide-react";

type AppShellProps = {
  title: string;
  subtitle?: string;
  unhealthyCount?: number;
  flaggedCount?: number;
  apiStatus?: "connected" | "error" | "loading";
  lastUpdated?: string | null;
  onRefresh?: () => void;
  refreshing?: boolean;
  headerRight?: React.ReactNode;
  children: React.ReactNode;
};

function BrandMark() {
  return (
    <svg
      width="26"
      height="26"
      viewBox="0 0 28 28"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <path
        d="M14 2L24.5 8V20L14 26L3.5 20V8L14 2Z"
        fill="#141518"
        stroke="#141518"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path
        d="M14 7.5L19.5 10.7V17.3L14 20.5L8.5 17.3V10.7L14 7.5Z"
        stroke="#ffffff"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <circle cx="14" cy="14" r="2.2" fill="#34d399" />
    </svg>
  );
}

export function AppShell({
  title,
  subtitle,
  unhealthyCount,
  flaggedCount,
  apiStatus = "connected",
  lastUpdated,
  onRefresh,
  refreshing = false,
  headerRight,
  children,
}: AppShellProps) {
  const pathname = usePathname();
  const isHome = pathname === "/";
  const isAudit = pathname.startsWith("/audit");

  return (
    <div className="flex min-h-screen w-full bg-[#f5f5f2] text-[#141518]">
      {/* Left Navigation Rail */}
      <aside className="sticky top-0 hidden h-screen w-56 shrink-0 flex-col border-r border-[#e4e4dd] bg-[#fafaf8] lg:flex">
        <div className="flex h-14 items-center gap-2.5 border-b border-[#e4e4dd] px-4">
          <BrandMark />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold tracking-tight text-[#141518]">
              Kube Copilot
            </p>
            <p className="font-mono text-[11.5px] uppercase tracking-wider text-[#5f6675]">
              SRE Workbench
            </p>
          </div>
        </div>

        <nav className="flex-1 space-y-6 px-3 py-4" aria-label="Primary">
          <div>
            <p className="mb-2 px-2 font-mono text-[11.5px] font-medium uppercase tracking-widest text-[#5f6675]">
              Console
            </p>
            <ul className="space-y-1">
              <li>
                <Link
                  href="/"
                  className={`flex items-center justify-between rounded-lg px-2.5 py-2 text-sm font-medium transition-colors ${
                    isHome
                      ? "bg-[#141518] text-white shadow-xs"
                      : "text-[#4e5463] hover:bg-[#efefea] hover:text-[#141518]"
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Activity className="h-4 w-4 shrink-0" />
                    Incidents
                  </span>
                  {typeof unhealthyCount === "number" && (
                    <span
                      className={`rounded-md px-1.5 py-0.5 font-mono text-xs tabular-nums ${
                        isHome
                          ? unhealthyCount > 0
                            ? "bg-rose-500/25 text-rose-200"
                            : "bg-white/15 text-white"
                          : unhealthyCount > 0
                            ? "bg-rose-100 text-rose-700"
                            : "bg-[#e4e4dd] text-[#4e5463]"
                      }`}
                    >
                      {unhealthyCount}
                    </span>
                  )}
                </Link>
              </li>
              <li>
                <Link
                  href="/audit"
                  className={`flex items-center justify-between rounded-lg px-2.5 py-2 text-sm font-medium transition-colors ${
                    isAudit
                      ? "bg-[#141518] text-white shadow-xs"
                      : "text-[#4e5463] hover:bg-[#efefea] hover:text-[#141518]"
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <FileClock className="h-4 w-4 shrink-0" />
                    Audit log
                  </span>
                </Link>
              </li>
            </ul>
          </div>

          {isHome && (
            <div>
              <p className="mb-2 px-2 font-mono text-[11.5px] font-medium uppercase tracking-widest text-[#5f6675]">
                Jump to
              </p>
              <ul className="space-y-1 text-xs">
                <li>
                  <a
                    href="#topology"
                    className="flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[#4e5463] transition-colors hover:bg-[#efefea] hover:text-[#141518]"
                  >
                    <Box className="h-3.5 w-3.5 text-[#5f6675]" />
                    3D Cluster Map
                  </a>
                </li>
                <li>
                  <a
                    href="#workbench"
                    className="flex items-center justify-between rounded-lg px-2.5 py-1.5 text-[#4e5463] transition-colors hover:bg-[#efefea] hover:text-[#141518]"
                  >
                    <span className="flex items-center gap-2.5">
                      <Layers className="h-3.5 w-3.5 text-[#5f6675]" />
                      Pods &amp; Anomalies
                    </span>
                    {typeof flaggedCount === "number" && flaggedCount > 0 && (
                      <span className="font-mono text-[11.5px] text-amber-700 tabular-nums">
                        {flaggedCount}
                      </span>
                    )}
                  </a>
                </li>
                <li>
                  <a
                    href="#inspector"
                    className="flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[#4e5463] transition-colors hover:bg-[#efefea] hover:text-[#141518]"
                  >
                    <Terminal className="h-3.5 w-3.5 text-[#5f6675]" />
                    Diagnosis &amp; Actions
                  </a>
                </li>
              </ul>
            </div>
          )}
        </nav>

        {/* Footer Telemetry Status */}
        <div className="border-t border-[#e4e4dd] p-3 text-xs">
          <div className="rounded-lg border border-[#e4e4dd] bg-white p-2.5">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 font-medium text-[#141518]">
                <span
                  className={`h-2 w-2 rounded-full ${
                    apiStatus === "error"
                      ? "bg-rose-500"
                      : apiStatus === "loading"
                        ? "bg-amber-400 animate-pulse"
                        : "bg-emerald-500"
                  }`}
                />
                {apiStatus === "error"
                  ? "API Unreachable"
                  : apiStatus === "loading"
                    ? "Syncing…"
                    : "Cluster Connected"}
              </span>
              <ShieldCheck className="h-3.5 w-3.5 text-[#5f6675]" />
            </div>
            {lastUpdated && (
              <p className="mt-1 font-mono text-[11.5px] text-[#5f6675] tabular-nums">
                Updated {lastUpdated}
              </p>
            )}
            <div className="mt-2 flex items-center justify-between border-t border-[#efefea] pt-2 font-mono text-[11.5px] text-[#5f6675]">
              <span>
                <kbd className="rounded border border-[#d1d1c8] bg-[#f5f5f2] px-1 py-0.5 text-[#141518]">
                  /
                </kbd>{" "}
                filter
              </span>
              <span>
                <kbd className="rounded border border-[#d1d1c8] bg-[#f5f5f2] px-1 py-0.5 text-[#141518]">
                  r
                </kbd>{" "}
                refresh
              </span>
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Sticky Top Command Bar */}
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-4 border-b border-[#e4e4dd] bg-[#fafaf8]/95 px-4 backdrop-blur-sm sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex items-center gap-2 lg:hidden">
              <BrandMark />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="truncate text-sm font-semibold tracking-tight text-[#141518] sm:text-base">
                  {title}
                </h1>
                {subtitle && (
                  <span className="hidden truncate text-xs text-[#5f6675] md:inline">
                    — {subtitle}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {/* Mobile nav switch */}
            <div className="flex items-center gap-1 lg:hidden">
              <Link
                href="/"
                className={`rounded-md px-2.5 py-1.5 text-xs font-medium ${
                  isHome ? "bg-[#141518] text-white" : "text-[#4e5463] hover:bg-[#efefea]"
                }`}
              >
                Incidents
              </Link>
              <Link
                href="/audit"
                className={`rounded-md px-2.5 py-1.5 text-xs font-medium ${
                  isAudit ? "bg-[#141518] text-white" : "text-[#4e5463] hover:bg-[#efefea]"
                }`}
              >
                Audit
              </Link>
            </div>

            {headerRight}

            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                disabled={refreshing}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#d1d1c8] bg-white px-3 py-1.5 text-xs font-medium text-[#141518] shadow-2xs transition hover:border-[#b5b5aa] hover:bg-[#f5f5f2] disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
                <span>Refresh</span>
              </button>
            )}
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1600px] flex-1 px-4 py-5 sm:px-6">{children}</main>
      </div>
    </div>
  );
}
