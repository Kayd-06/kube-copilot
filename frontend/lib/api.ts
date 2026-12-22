import type { ActionDetail, ActionRecord, ActionsConfig, ApproverSession, AuditEvent, ProposeResponse } from "./types";
import type { AnomaliesResponse, DiagnoseResponse, IncidentSaved, UnhealthyPodsResponse } from "./types";

// Same-origin `/api` is proxied by app/api/[...path] to BACKEND_URL (or localhost:8000).
// Set NEXT_PUBLIC_API_URL to talk to the API directly (local `make backend-dev` still works).
export const API_BASE =
  process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, "") || "/api";

async function readError(response: Response): Promise<string> {
  try {
    const body = await response.json();
    if (typeof body?.detail === "string") return body.detail;
    return JSON.stringify(body);
  } catch {
    return `${response.status} ${response.statusText}`;
  }
}

export async function fetchUnhealthyPods(): Promise<UnhealthyPodsResponse> {
  const response = await fetch(`${API_BASE}/pods/unhealthy`, { cache: "no-store" });
  if (!response.ok) throw new Error(await readError(response));
  return response.json();
}

export async function fetchAnomalies(namespace?: string): Promise<AnomaliesResponse> {
  const params = new URLSearchParams();
  if (namespace) params.set("namespace", namespace);
  const query = params.toString();
  const response = await fetch(`${API_BASE}/anomalies${query ? `?${query}` : ""}`, { cache: "no-store" });
  if (!response.ok) throw new Error(await readError(response));
  return response.json();
}

export async function diagnosePod(namespace: string, name: string): Promise<DiagnoseResponse> {
  const response = await fetch(
    `${API_BASE}/pods/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/diagnose`,
    { cache: "no-store" },
  );
  if (!response.ok) throw new Error(await readError(response));
  return response.json();
}

export type DiagnoseStreamHandlers = {
  onContext?: (data: Pick<DiagnoseResponse, "pod" | "events" | "logs" | "anomaly" | "anomaly_unavailable">) => void;
  onCitations?: (data: { citations: DiagnoseResponse["citations"]; knowledge_unavailable?: boolean }) => void;
  onToken?: (text: string) => void;
  onDiagnosis?: (data: DiagnoseResponse["diagnosis"]) => void;
  onWarning?: (detail: string) => void;
  onError?: (detail: string) => void;
};

function parseSseBlock(block: string): { event: string; data: string } | null {
  let event = "message";
  const dataLines: string[] = [];
  for (const rawLine of block.split("\n")) {
    const line = rawLine.replace(/\r$/, "");
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("event:")) {
      event = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trimStart());
    }
  }
  if (dataLines.length === 0) return null;
  return { event, data: dataLines.join("\n") };
}

export async function diagnosePodStream(
  namespace: string,
  name: string,
  handlers: DiagnoseStreamHandlers,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch(
    `${API_BASE}/pods/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/diagnose?stream=true`,
    { cache: "no-store", signal, headers: { Accept: "text/event-stream" } },
  );
  if (!response.ok) throw new Error(await readError(response));
  if (!response.body) throw new Error("The diagnosis stream was empty");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const dispatch = (event: string, raw: string) => {
    let parsed: unknown = raw;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // token events are already JSON, but be tolerant of plain text
    }
    if (event === "token") {
      const text =
        typeof parsed === "object" && parsed !== null && "text" in parsed
          ? String((parsed as { text: unknown }).text ?? "")
          : typeof parsed === "string"
            ? parsed
            : "";
      if (text) handlers.onToken?.(text);
      return;
    }
    if (event === "context" && parsed && typeof parsed === "object") {
      handlers.onContext?.(parsed as DiagnoseResponse);
      const ctx = parsed as { citations?: DiagnoseResponse["citations"]; knowledge_unavailable?: boolean };
      if (ctx.citations) {
        handlers.onCitations?.({
          citations: ctx.citations,
          knowledge_unavailable: ctx.knowledge_unavailable,
        });
      }
      return;
    }
    if (event === "citations" && parsed && typeof parsed === "object") {
      handlers.onCitations?.(parsed as { citations: DiagnoseResponse["citations"]; knowledge_unavailable?: boolean });
      return;
    }
    if (event === "diagnosis" && parsed && typeof parsed === "object") {
      handlers.onDiagnosis?.(parsed as DiagnoseResponse["diagnosis"]);
      return;
    }
    if (event === "warning") {
      const detail =
        typeof parsed === "object" && parsed !== null && "detail" in parsed
          ? String((parsed as { detail: unknown }).detail ?? "")
          : "";
      handlers.onWarning?.(detail);
      return;
    }
    if (event === "error") {
      const detail =
        typeof parsed === "object" && parsed !== null && "detail" in parsed
          ? String((parsed as { detail: unknown }).detail ?? "Diagnosis failed")
          : "Diagnosis failed";
      handlers.onError?.(detail);
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
    let separator: number;
    while ((separator = buffer.indexOf("\n\n")) !== -1) {
      const block = buffer.slice(0, separator);
      buffer = buffer.slice(separator + 2);
      const parsed = parseSseBlock(block);
      if (parsed) dispatch(parsed.event, parsed.data);
    }
    if (done) break;
  }
  if (buffer.trim()) {
    const parsed = parseSseBlock(buffer);
    if (parsed) dispatch(parsed.event, parsed.data);
  }
}

export async function saveIncident(payload: {
  pod_name: string;
  namespace: string;
  reason?: string | null;
  root_cause: string;
  fix: string;
  notes?: string;
}): Promise<IncidentSaved> {
  const response = await fetch(`${API_BASE}/incidents`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw new Error(await readError(response));
  return response.json();
}

// ---- Safe actions ----

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function authHeaders(token?: string | null): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function postJson<T>(path: string, body?: unknown, token?: string | null): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders(token) },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  if (!response.ok) throw new ApiError(response.status, await readError(response));
  return response.json();
}

async function getJson<T>(path: string, token?: string | null): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, { headers: authHeaders(token), cache: "no-store" });
  if (!response.ok) throw new ApiError(response.status, await readError(response));
  return response.json();
}

export const fetchActionsConfig = () => getJson<ActionsConfig>("/actions/config");

export const proposeActions = (namespace: string, name: string, actor?: string, token?: string | null) =>
  postJson<ProposeResponse>(
    `/pods/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/actions/propose`,
    actor ? { actor } : {},
    token,
  );

export const fetchAction = (id: string, token?: string | null) =>
  getJson<ActionDetail>(`/actions/${encodeURIComponent(id)}`, token);

export const fetchActions = (limit = 100, token?: string | null) =>
  getJson<{ actions: ActionRecord[]; count: number }>(`/actions?limit=${limit}`, token);

export const fetchAudit = (limit = 300, token?: string | null) =>
  getJson<{ events: AuditEvent[]; count: number }>(`/audit?limit=${limit}`, token);

export const approveAction = (id: string, actor?: string, token?: string | null, comment?: string) =>
  postJson<ActionRecord>(`/actions/${encodeURIComponent(id)}/approve`, { actor, comment }, token);

export const rejectAction = (id: string, actor?: string, token?: string | null, comment?: string) =>
  postJson<ActionRecord>(`/actions/${encodeURIComponent(id)}/reject`, { actor, comment }, token);

export const revertAction = (id: string, actor?: string, token?: string | null) =>
  postJson<ActionRecord>(`/actions/${encodeURIComponent(id)}/revert`, { actor }, token);

export const approverLogin = (username: string, password: string) =>
  postJson<ApproverSession>("/auth/login", { username, password });

export async function fetchApproverMe(token: string): Promise<{ username: string; method: string }> {
  const response = await fetch(`${API_BASE}/auth/me`, { headers: authHeaders(token), cache: "no-store" });
  if (!response.ok) throw new ApiError(response.status, await readError(response));
  return response.json();
}
