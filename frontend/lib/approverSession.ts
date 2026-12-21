import type { ApproverSession } from "./types";

// Session token of the signed-in approver. sessionStorage: cleared when the tab closes.
// Shared by the safe-actions panel and the audit log page.
export const SESSION_KEY = "kube-copilot.approver";

export function loadSession(): ApproverSession | null {
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as ApproverSession;
    if (!s.token || s.expires_at * 1000 <= Date.now()) return null;
    return s;
  } catch {
    return null;
  }
}

export function saveSession(s: ApproverSession): void {
  window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(s));
}

export function clearSession(): void {
  window.sessionStorage.removeItem(SESSION_KEY);
}
