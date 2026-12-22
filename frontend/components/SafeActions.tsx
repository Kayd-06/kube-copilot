"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  ChevronRight,
  ExternalLink,
  KeyRound,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  XCircle,
} from "lucide-react";
import {
  ApiError,
  approverLogin,
  approveAction,
  fetchAction,
  fetchActionsConfig,
  fetchApproverMe,
  proposeActions,
  rejectAction,
  revertAction,
} from "@/lib/api";
import { clearSession, loadSession, saveSession } from "@/lib/approverSession";
import type {
  ActionDetail,
  ActionRecord,
  ActionStatus,
  ActionsConfig,
  ApproverSession,
  AuditEvent,
} from "@/lib/types";

const ACTOR_KEY = "kube-copilot.actor";

type Identity = {
  /** Approver auth is required by the backend. */
  authRequired: boolean;
  /** Signed-in approver's session token, if any. */
  token: string | null;
  /** Self-declared name, only used when auth is switched off. */
  actor: string;
  onAuthLost: () => void;
};

export function SignInForm({
  onSignedIn,
  submitLabel = "Sign in to approve",
}: {
  onSignedIn: (s: ApproverSession) => void;
  submitLabel?: string;
}) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onSignedIn(await approverLogin(username.trim(), password));
      setPassword("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-wrap items-center gap-2">
      <input
        value={username}
        onChange={(e) => setUsername(e.target.value)}
        placeholder="Approver username"
        autoComplete="username"
        className="min-w-[120px] flex-1 rounded-lg border border-[#d1d1c8] bg-white px-2.5 py-1.5 text-xs text-[#141518] placeholder:text-[#767d8d] focus:border-blue-500 focus:outline-none"
      />
      <input
        type="password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        placeholder="Password"
        autoComplete="current-password"
        className="min-w-[110px] flex-1 rounded-lg border border-[#d1d1c8] bg-white px-2.5 py-1.5 text-xs text-[#141518] placeholder:text-[#767d8d] focus:border-blue-500 focus:outline-none"
      />
      <button
        type="submit"
        disabled={busy || !username.trim() || !password}
        className="inline-flex items-center gap-1.5 rounded-lg border border-[#d1d1c8] bg-[#f5f5f2] px-3 py-1.5 text-xs font-medium text-[#141518] transition hover:bg-[#e9e9e2] disabled:opacity-50"
      >
        <KeyRound className="h-3.5 w-3.5" />
        {busy ? "Signing in…" : submitLabel}
      </button>
      {error && <span className="text-xs font-medium text-rose-600">{error}</span>}
    </form>
  );
}

export function statusTone(status: ActionStatus): string {
  switch (status) {
    case "proposed":
      return "bg-blue-50 text-blue-700 ring-blue-200";
    case "resolved":
      return "bg-emerald-50 text-emerald-700 ring-emerald-200";
    case "executing":
    case "verifying":
      return "bg-amber-50 text-amber-800 ring-amber-200";
    case "blocked":
    case "failed":
    case "not_resolved":
      return "bg-rose-50 text-rose-700 ring-rose-200";
    default:
      return "bg-[#efefea] text-[#4e5463] ring-[#d1d1c8]";
  }
}

export function describeAction(
  a: Pick<ActionRecord, "kind" | "params"> & { target_kind?: string },
): string {
  const ns = String(a.params.namespace ?? "?");
  const name = String(a.params.name ?? "?");
  const [op, kind] = a.kind.includes("_")
    ? [a.kind.slice(0, a.kind.indexOf("_")), a.kind.slice(a.kind.indexOf("_") + 1)]
    : ["", ""];
  const nouns: Record<string, string> = {
    deployment: "deployment",
    statefulset: "statefulset",
    daemonset: "daemonset",
  };
  const noun = nouns[kind];
  if (noun && op === "rollback") return `Roll back ${noun} ${ns}/${name} to its previous revision`;
  if (noun && op === "restart") return `Rolling restart of ${noun} ${ns}/${name}`;
  if (noun && op === "scale")
    return `Scale ${noun} ${ns}/${name} to ${String(a.params.replicas)} replicas`;
  if (a.kind === "delete_pod") {
    const owner =
      a.target_kind === "Pod" || !a.target_kind ? "its controller" : `its ${a.target_kind}`;
    return `Delete crashlooping pod ${ns}/${name} (${owner} recreates it)`;
  }
  return `${a.kind || "(empty)"} — not an allowed action`;
}

function DiffView({ diff }: { diff: string }) {
  if (!diff) return <p className="text-xs text-[#767d8d]">No changes in the dry run.</p>;
  return (
    <pre className="max-h-60 overflow-auto rounded-lg border border-[#252d3d] bg-[#0e1117] px-3 py-2.5 font-mono text-[11px] leading-5">
      {diff.split("\n").map((line, i) => (
        <div
          key={i}
          className={
            line.startsWith("+") && !line.startsWith("+++")
              ? "bg-emerald-500/10 text-emerald-300"
              : line.startsWith("-") && !line.startsWith("---")
                ? "bg-rose-500/10 text-rose-300"
                : line.startsWith("@@")
                  ? "text-sky-300"
                  : "text-slate-400"
          }
        >
          {line || " "}
        </div>
      ))}
    </pre>
  );
}

export function Timeline({ events }: { events: AuditEvent[] }) {
  if (!events.length) return null;
  return (
    <ol className="space-y-1.5 border-l-2 border-[#e4e4dd] pl-3">
      {events.map((e) => (
        <li key={e.id} className="text-xs">
          <span className="font-mono text-[11px] text-[#767d8d] tabular-nums">
            {new Date(e.ts).toLocaleTimeString()}
          </span>{" "}
          <span className="font-medium text-[#141518]">{e.event.replaceAll("_", " ")}</span>{" "}
          <span className="text-[#767d8d]">by {e.actor}</span>
          {typeof e.detail.reason === "string" && (
            <span className="text-[#4e5463]"> — {e.detail.reason}</span>
          )}
          {typeof e.detail.error === "string" && (
            <span className="text-rose-600"> — {e.detail.error}</span>
          )}
        </li>
      ))}
    </ol>
  );
}

function ProposalCard({
  initial,
  identity,
  killSwitch,
  onRevertProposed,
}: {
  initial: ActionRecord;
  identity: Identity;
  killSwitch: boolean;
  onRevertProposed: (a: ActionRecord) => void;
}) {
  const canDecide = identity.authRequired ? Boolean(identity.token) : Boolean(identity.actor);
  const declared = identity.authRequired ? undefined : identity.actor;
  const [action, setAction] = useState<ActionDetail>({ ...initial, timeline: [] });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reading an action's details and timeline needs a signed-in approver when auth is on.
  const needsSignIn = identity.authRequired && !identity.token;
  const token = identity.token;

  const refresh = useCallback(async () => {
    if (needsSignIn) return;
    try {
      setAction(await fetchAction(initial.id, token));
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401 && identity.authRequired) identity.onAuthLost();
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [initial.id, needsSignIn, token, identity]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (action.status !== "executing" && action.status !== "verifying") return;
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [action.status, refresh]);

  const decide = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401 && identity.authRequired)
        identity.onAuthLost();
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      await refresh();
    }
  };

  const v = action.verification;
  const last = v?.samples[v.samples.length - 1];
  return (
    <div className="space-y-3 rounded-xl border border-[#e4e4dd] bg-white p-4 shadow-2xs">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-[#141518]">{describeAction(action)}</p>
          {action.rationale && (
            <p className="mt-1 text-xs leading-5 text-[#4e5463]">LLM: {action.rationale}</p>
          )}
          {action.reverts_action_id && (
            <p className="mt-1 font-mono text-[11px] text-[#767d8d]">
              Reverts action {action.reverts_action_id}
            </p>
          )}
        </div>
        <span
          className={`rounded-md px-2 py-0.5 font-mono text-[11px] font-medium ring-1 ${statusTone(action.status)}`}
        >
          {action.status.replace("_", " ")}
        </span>
      </div>

      {action.violations.length > 0 && (
        <ul className="space-y-1 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
          {action.violations.map((x) => (
            <li key={x} className="flex items-start gap-1.5">
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600" />
              <span>Policy: {x}</span>
            </li>
          ))}
        </ul>
      )}

      {action.preview?.dry_run_ok && (
        <div>
          <h4 className="mb-1.5 font-mono text-[10px] font-medium uppercase tracking-wider text-[#767d8d]">
            Server-side dry run diff
          </h4>
          <DiffView diff={action.preview.diff} />
        </div>
      )}

      {action.status === "proposed" && (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            disabled={busy || killSwitch || !canDecide}
            onClick={() =>
              void decide(() => approveAction(action.id, declared, identity.token))
            }
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white shadow-2xs transition hover:bg-emerald-700 disabled:opacity-50"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            Approve &amp; execute
          </button>
          <button
            type="button"
            disabled={busy || !canDecide}
            onClick={() =>
              void decide(() => rejectAction(action.id, declared, identity.token))
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#d1d1c8] bg-white px-3 py-1.5 text-xs font-medium text-[#141518] transition hover:bg-[#f5f5f2] disabled:opacity-50"
          >
            <XCircle className="h-3.5 w-3.5 text-[#767d8d]" />
            Reject
          </button>
          {!canDecide && (
            <span className="text-xs text-[#767d8d]">
              {identity.authRequired
                ? "Sign in above to approve or reject."
                : "Enter your name above to approve or reject."}
            </span>
          )}
        </div>
      )}

      {action.status === "verifying" && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          Executed; verifying recovery
          {last ? ` (${last.ready}/${last.desired} ready, ${Math.round(last.t)}s elapsed)` : "…"}
        </p>
      )}

      {v && action.status !== "verifying" && (
        <div
          className={`rounded-lg border px-3 py-2 text-xs ${
            v.resolved
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-rose-200 bg-rose-50 text-rose-900"
          }`}
        >
          <p className="font-medium">
            {v.resolved
              ? `Resolved in ${v.time_to_recovery_seconds ?? "?"}s`
              : "Not resolved within verification window"}
            {v.reason ? ` — ${v.reason}` : ""}
          </p>
          {v.disruption_signals.length > 0 && (
            <p className="mt-1 opacity-85">Signals: {v.disruption_signals.join("; ")}</p>
          )}
        </div>
      )}

      {action.error && <p className="text-xs font-medium text-rose-600">{action.error}</p>}

      {action.revertible &&
        ["resolved", "not_resolved", "failed"].includes(action.status) && (
          <button
            type="button"
            disabled={busy || !canDecide}
            onClick={() =>
              void decide(async () => {
                const r = await revertAction(action.id, declared, identity.token);
                onRevertProposed(r);
              })
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-900 transition hover:bg-amber-100 disabled:opacity-50"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Propose revert to pre-action state
          </button>
        )}

      {error && <p className="text-xs font-medium text-rose-600">{error}</p>}

      {(action.timeline.length > 0 || needsSignIn) && (
        <details className="group pt-1">
          <summary className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-[#4e5463] hover:text-[#141518]">
            <ChevronRight className="h-3.5 w-3.5 transition group-open:rotate-90" />
            Timeline{action.timeline.length > 0 ? ` (${action.timeline.length})` : ""}
          </summary>
          {needsSignIn && (
            <p className="mt-2 pl-1 text-xs text-[#767d8d]">
              Sign in as an approver to see this action&apos;s timeline.
            </p>
          )}
          <div className="mt-2 pl-1">
            <Timeline events={action.timeline} />
          </div>
        </details>
      )}
    </div>
  );
}

export function SafeActionsPanel({ namespace, pod }: { namespace: string; pod: string }) {
  const [config, setConfig] = useState<ActionsConfig | null>(null);
  const [actor, setActor] = useState("");
  const [session, setSession] = useState<ApproverSession | null>(null);
  const [actions, setActions] = useState<ActionRecord[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setActor(window.localStorage.getItem(ACTOR_KEY) || "");
    const saved = loadSession();
    if (saved) {
      fetchApproverMe(saved.token)
        .then(() => setSession(saved))
        .catch(() => clearSession());
    }
    fetchActionsConfig().then(setConfig).catch(() => setConfig(null));
  }, []);

  useEffect(() => {
    setActions([]);
    setNote(null);
    setError(null);
  }, [namespace, pod]);

  const signOut = () => {
    clearSession();
    setSession(null);
  };

  // Older backends don't report approver_auth_required; treat auth as required unless told otherwise.
  const authRequired = config ? config.approver_auth_required !== false : true;
  const approversConfigured = config ? config.approvers_configured !== false : true;
  const identity: Identity = {
    authRequired,
    token: session?.token ?? null,
    actor: actor.trim(),
    onAuthLost: signOut,
  };

  const onPropose = async () => {
    setLoading(true);
    setError(null);
    setNote(null);
    try {
      const res = await proposeActions(namespace, pod);
      setActions(res.actions);
      setNote(res.note || (res.actions.length === 0 ? "No safe action proposed." : null));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-3 rounded-xl border border-[#e4e4dd] bg-[#fafaf8] p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-emerald-600" />
          <h3 className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[#141518]">
            Safe actions
          </h3>
        </div>
        <Link
          href="/audit"
          className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700 hover:underline"
        >
          Audit log
          <ExternalLink className="h-3 w-3" />
        </Link>
      </div>

      {config && !config.enabled ? (
        <p className="text-xs text-[#767d8d]">
          Remediation is disabled on the backend (set{" "}
          <code className="rounded bg-[#efefea] px-1 py-0.5 font-mono text-[#141518]">
            ACTIONS_ENABLED=true
          </code>
          ).
        </p>
      ) : (
        <>
          <p className="text-xs leading-5 text-[#4e5463]">
            The LLM can only propose rollbacks, rolling restarts, scales (1–5) or deleting one
            crashlooping pod in explicit allowlists. Policy is checked in code, every change dry-runs
            first, and nothing runs until you approve.
          </p>
          {authRequired ? (
            <div className="space-y-2.5">
              {session ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-950">
                  <span>
                    Signed in as{" "}
                    <span className="font-mono font-semibold text-emerald-800">
                      {session.username}
                    </span>
                    . Approvals are recorded under this account.
                  </span>
                  <button
                    type="button"
                    onClick={signOut}
                    className="font-medium text-emerald-800 underline hover:text-emerald-950"
                  >
                    Sign out
                  </button>
                </div>
              ) : !approversConfigured ? (
                <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  Approvals are locked: no approvers are configured on the backend. Set{" "}
                  <code className="font-mono">ACTIONS_APPROVERS</code> (see docs/SAFE_ACTIONS.md).
                </p>
              ) : (
                <div className="space-y-2 rounded-lg border border-[#e4e4dd] bg-white p-3">
                  <p className="text-xs font-medium text-[#4e5463]">
                    Sign in as an approver to approve or reject a fix, and to see action details and the audit log.
                  </p>
                  <SignInForm
                    onSignedIn={(s) => {
                      saveSession(s);
                      setSession(s);
                    }}
                  />
                </div>
              )}
              <button
                type="button"
                disabled={loading}
                onClick={() => void onPropose()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#141518] px-3.5 py-2 text-xs font-medium text-white shadow-2xs transition hover:bg-[#2a2d35] disabled:opacity-60"
              >
                <Sparkles className="h-3.5 w-3.5 text-emerald-400" />
                {loading ? "Asking the LLM…" : "Propose remediation"}
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={actor}
                onChange={(e) => {
                  setActor(e.target.value);
                  window.localStorage.setItem(ACTOR_KEY, e.target.value);
                }}
                placeholder="Your name (recorded in audit)"
                className="w-56 rounded-lg border border-[#d1d1c8] bg-white px-3 py-1.5 text-xs text-[#141518] placeholder:text-[#767d8d]"
              />
              <button
                type="button"
                disabled={loading}
                onClick={() => void onPropose()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#141518] px-3.5 py-2 text-xs font-medium text-white shadow-2xs transition hover:bg-[#2a2d35] disabled:opacity-60"
              >
                <Sparkles className="h-3.5 w-3.5 text-emerald-400" />
                {loading ? "Asking the LLM…" : "Propose remediation"}
              </button>
            </div>
          )}
          {config?.kill_switch && (
            <p className="text-xs font-medium text-rose-600">
              Global kill switch is ON: proposals only, no execution.
            </p>
          )}
        </>
      )}
      {error && <p className="text-xs font-medium text-rose-600">{error}</p>}
      {note && <p className="text-xs text-[#4e5463]">{note}</p>}
      <div className="space-y-3">
        {actions.map((a) => (
          <ProposalCard
            key={a.id}
            initial={a}
            identity={identity}
            killSwitch={Boolean(config?.kill_switch)}
            onRevertProposed={(r) => setActions((prev) => [...prev, r])}
          />
        ))}
      </div>
    </div>
  );
}
