"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  FileClock,
  KeyRound,
  Search,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { SignInForm, describeAction, statusTone } from "@/components/SafeActions";
import {
  ApiError,
  fetchActions,
  fetchActionsConfig,
  fetchApproverMe,
  fetchAudit,
} from "@/lib/api";
import { clearSession, loadSession, saveSession } from "@/lib/approverSession";
import type { ActionRecord, ActionStatus, ApproverSession, AuditEvent } from "@/lib/types";

export default function AuditPage() {
  const [actions, setActions] = useState<ActionRecord[]>([]);
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<"all" | ActionStatus>("all");
  const [search, setSearch] = useState("");
  // null until /actions/config has answered.
  const [authRequired, setAuthRequired] = useState<boolean | null>(null);
  const [approversConfigured, setApproversConfigured] = useState(true);
  const [session, setSession] = useState<ApproverSession | null>(null);
  const [sessionChecked, setSessionChecked] = useState(false);

  useEffect(() => {
    const saved = loadSession();
    if (saved) {
      fetchApproverMe(saved.token)
        .then(() => setSession(saved))
        .catch(() => clearSession())
        .finally(() => setSessionChecked(true));
    } else {
      setSessionChecked(true);
    }
    fetchActionsConfig()
      // Older backends don't report the flag; treat auth as required unless it says otherwise.
      .then((c) => {
        setAuthRequired(c.approver_auth_required !== false);
        setApproversConfigured(c.approvers_configured !== false);
      })
      .catch(() => setAuthRequired(true));
  }, []);

  const signOut = useCallback(() => {
    clearSession();
    setSession(null);
    setActions([]);
    setEvents([]);
    setLastUpdated(null);
  }, []);

  const needsSignIn = authRequired === true && !session;
  const ready = authRequired !== null && sessionChecked && !needsSignIn;
  const token = session?.token ?? null;

  const load = useCallback(async () => {
    if (!ready) return;
    setLoading(true);
    try {
      const [a, e] = await Promise.all([fetchActions(100, token), fetchAudit(300, token)]);
      setActions(a.actions);
      setEvents(e.events);
      setError(null);
      setLastUpdated(
        new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 401 && authRequired) {
        signOut();
        setError("Your sign-in expired. Sign in again to see the audit log.");
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [ready, token, authRequired, signOut]);

  useEffect(() => {
    if (!ready) return;
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [ready, load]);

  const stats = useMemo(() => {
    const resolved = actions.filter((a) => a.status === "resolved").length;
    const pending = actions.filter((a) => a.status === "proposed" || a.status === "verifying").length;
    const blockedOrFailed = actions.filter((a) =>
      ["blocked", "failed", "not_resolved"].includes(a.status),
    ).length;
    return { resolved, pending, blockedOrFailed };
  }, [actions]);

  const filteredActions = useMemo(() => {
    const q = search.trim().toLowerCase();
    return actions.filter((a) => {
      if (statusFilter !== "all" && a.status !== statusFilter) return false;
      if (!q) return true;
      return (
        describeAction(a).toLowerCase().includes(q) ||
        a.id.toLowerCase().includes(q) ||
        (a.decided_by || "").toLowerCase().includes(q) ||
        a.status.toLowerCase().includes(q)
      );
    });
  }, [actions, statusFilter, search]);

  const apiStatus = error
    ? "error"
    : loading || authRequired === null || !sessionChecked
      ? "loading"
      : "connected";

  return (
    <AppShell
      title="Audit Log"
      subtitle="Safe remediation proposals, approvals, executions & verification"
      apiStatus={apiStatus}
      lastUpdated={lastUpdated}
      onRefresh={() => void load()}
      refreshing={loading}
      headerRight={
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#d1d1c8] bg-white px-3 py-1.5 text-xs font-medium text-[#141518] shadow-2xs transition hover:bg-[#f5f5f2]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to incidents
        </Link>
      }
    >
      <div className="space-y-5 animate-fade-up">
        {authRequired && session && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-2.5 text-xs text-emerald-950">
            <span>
              Signed in as{" "}
              <span className="font-mono font-semibold text-emerald-800">{session.username}</span>.
            </span>
            <button
              type="button"
              onClick={signOut}
              className="font-medium text-emerald-800 underline hover:text-emerald-950"
            >
              Sign out
            </button>
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
            {error}
          </div>
        )}

        {needsSignIn && sessionChecked && (
          <section className="space-y-3 rounded-xl border border-[#e4e4dd] bg-white p-5 shadow-2xs">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-[#4e5463]" />
              <h2 className="text-sm font-semibold text-[#141518]">Approver sign-in required</h2>
            </div>
            <p className="text-xs text-[#4e5463]">
              Sign in as an approver to see proposals and the audit log.
            </p>
            {!approversConfigured ? (
              <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                No approvers are configured, so nobody can sign in. Set{" "}
                <code className="font-mono">ACTIONS_APPROVERS</code> (see docs/SAFE_ACTIONS.md).
              </p>
            ) : (
              <SignInForm
                submitLabel="Sign in"
                onSignedIn={(s) => {
                  saveSession(s);
                  setSession(s);
                  setError(null);
                }}
              />
            )}
          </section>
        )}

        {ready && (
          <>
            {/* Summary Strip */}
            <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <div className="rounded-xl border border-[#e4e4dd] bg-white p-4 shadow-2xs">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[11px] uppercase tracking-wider text-[#767d8d]">
                    Total actions
                  </span>
                  <ShieldCheck className="h-4 w-4 text-[#767d8d]" />
                </div>
                <p className="mt-2 font-mono text-2xl font-semibold text-[#141518] tabular-nums">
                  {actions.length}
                </p>
              </div>
              <div className="rounded-xl border border-[#e4e4dd] bg-white p-4 shadow-2xs">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[11px] uppercase tracking-wider text-[#767d8d]">
                    Resolved
                  </span>
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                </div>
                <p className="mt-2 font-mono text-2xl font-semibold text-emerald-700 tabular-nums">
                  {stats.resolved}
                </p>
              </div>
              <div className="rounded-xl border border-[#e4e4dd] bg-white p-4 shadow-2xs">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[11px] uppercase tracking-wider text-[#767d8d]">
                    Blocked / failed
                  </span>
                  <ShieldAlert className="h-4 w-4 text-rose-600" />
                </div>
                <p className="mt-2 font-mono text-2xl font-semibold text-rose-700 tabular-nums">
                  {stats.blockedOrFailed}
                </p>
              </div>
              <div className="rounded-xl border border-[#e4e4dd] bg-white p-4 shadow-2xs">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[11px] uppercase tracking-wider text-[#767d8d]">
                    Audit events
                  </span>
                  <FileClock className="h-4 w-4 text-blue-600" />
                </div>
                <p className="mt-2 font-mono text-2xl font-semibold text-[#141518] tabular-nums">
                  {events.length}
                </p>
              </div>
            </section>

            {/* Actions Table */}
            <section className="overflow-hidden rounded-xl border border-[#e4e4dd] bg-white shadow-2xs">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e4e4dd] bg-[#fafaf8] px-5 py-3.5">
                <div>
                  <h2 className="text-sm font-semibold text-[#141518]">Remediation actions</h2>
                  <p className="text-xs text-[#767d8d]">
                    Every proposed, approved, rejected, executed, and verified remediation
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#767d8d]" />
                    <input
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Filter actions…"
                      className="w-48 rounded-lg border border-[#d1d1c8] bg-white py-1.5 pl-8 pr-3 text-xs text-[#141518] placeholder:text-[#767d8d] focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                  <div className="flex items-center rounded-lg border border-[#e4e4dd] bg-[#f5f5f2] p-0.5 text-[11px]">
                    {(["all", "resolved", "proposed", "blocked", "failed"] as const).map((s) => (
                      <button
                        key={s}
                        type="button"
                        onClick={() => setStatusFilter(s)}
                        className={`rounded-md px-2 py-1 font-medium capitalize transition ${
                          statusFilter === s
                            ? "bg-white text-[#141518] shadow-2xs"
                            : "text-[#4e5463] hover:text-[#141518]"
                        }`}
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#e4e4dd] bg-[#fafaf8] font-mono text-[10px] uppercase tracking-wider text-[#767d8d]">
                    <tr>
                      <th className="px-5 py-2.5 font-medium">Created</th>
                      <th className="px-3 py-2.5 font-medium">Action</th>
                      <th className="px-3 py-2.5 font-medium">Status</th>
                      <th className="px-3 py-2.5 font-medium">Decided by</th>
                      <th className="px-5 py-2.5 text-right font-medium">Recovery</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#efefea]">
                    {filteredActions.map((a) => (
                      <tr key={a.id} className="align-top transition hover:bg-[#fafaf8]">
                        <td className="whitespace-nowrap px-5 py-3 font-mono text-[11px] text-[#767d8d] tabular-nums">
                          {new Date(a.created_at).toLocaleString()}
                        </td>
                        <td className="px-3 py-3 text-[#141518]">
                          <p className="font-medium">{describeAction(a)}</p>
                          <p className="mt-0.5 font-mono text-[10px] text-[#767d8d]">id: {a.id}</p>
                          {a.violations.length > 0 && (
                            <div className="mt-1.5 rounded bg-rose-50 px-2 py-1 text-[11px] text-rose-700 ring-1 ring-rose-200/70">
                              {a.violations.join("; ")}
                            </div>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3">
                          <span
                            className={`rounded-md px-2 py-0.5 font-mono text-[11px] font-medium ring-1 ${statusTone(a.status)}`}
                          >
                            {a.status.replace("_", " ")}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 font-mono text-[#4e5463]">
                          {a.decided_by ?? "—"}
                        </td>
                        <td className="whitespace-nowrap px-5 py-3 text-right font-mono text-[#4e5463] tabular-nums">
                          {a.verification?.time_to_recovery_seconds != null ? (
                            <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-1.5 py-0.5 text-emerald-700">
                              <Clock className="h-3 w-3" />
                              {a.verification.time_to_recovery_seconds}s
                            </span>
                          ) : (
                            "—"
                          )}
                        </td>
                      </tr>
                    ))}
                    {filteredActions.length === 0 && (
                      <tr>
                        <td colSpan={5} className="px-5 py-10 text-center text-sm text-[#767d8d]">
                          {actions.length === 0
                            ? "No actions recorded yet."
                            : "No actions match the current filter."}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Audit Event Stream */}
            <section className="overflow-hidden rounded-xl border border-[#e4e4dd] bg-white shadow-2xs">
              <div className="flex items-center justify-between border-b border-[#e4e4dd] bg-[#fafaf8] px-5 py-3.5">
                <div>
                  <h2 className="text-sm font-semibold text-[#141518]">Event stream</h2>
                  <p className="text-xs text-[#767d8d]">
                    Immutable append-only log of policy checks, approvals, and verification samples
                  </p>
                </div>
                <span className="font-mono text-[11px] text-[#767d8d] tabular-nums">
                  {events.length} events
                </span>
              </div>
              <ul className="divide-y divide-[#efefea]">
                {events.map((e) => (
                  <li
                    key={e.id}
                    className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2.5 text-xs transition hover:bg-[#fafaf8]"
                  >
                    <span className="w-40 shrink-0 font-mono text-[11px] text-[#767d8d] tabular-nums">
                      {new Date(e.ts).toLocaleString()}
                    </span>
                    <span className="rounded bg-[#efefea] px-2 py-0.5 font-mono text-[11px] font-medium text-[#141518]">
                      {e.event}
                    </span>
                    <span className="font-mono text-[11px] text-[#4e5463]">{e.actor}</span>
                    {e.action_id && (
                      <span className="rounded bg-blue-50 px-1.5 py-0.5 font-mono text-[10px] text-blue-700">
                        {e.action_id}
                      </span>
                    )}
                    <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[#767d8d]">
                      {JSON.stringify(e.detail)}
                    </span>
                  </li>
                ))}
                {events.length === 0 && (
                  <li className="px-5 py-8 text-center text-sm text-[#767d8d]">No audit events yet.</li>
                )}
              </ul>
            </section>
          </>
        )}
      </div>
    </AppShell>
  );
}
