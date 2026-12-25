import type { User } from "../server/auth.js";
import type { Ball, MatchStore } from "../server/db.js";
import type { Chat } from "../server/chat.js";

export type { Ball, Chat, User };
export type Match = Awaited<ReturnType<MatchStore["list"]>>[number];
export type Session = { token: string; user: User };
export type Rank = { id: string; rank: number; name: string; points: number; predictions: number };
export type Commentary = { type: "commentary"; seq: number; text: string };
export type LiveMessage = Ball | Commentary | { type: "chat"; message: Chat };

export async function api<T>(path: string, options: { body?: object; token?: string; signal?: AbortSignal } = {}): Promise<T> {
  const response = await fetch("/api" + path, {
    method: options.body ? "POST" : "GET",
    body: options.body ? JSON.stringify(options.body) : undefined,
    headers: {
      ...(options.body && { "Content-Type": "application/json" }),
      ...(options.token && { Authorization: `Bearer ${options.token}` }),
    },
    signal: options.signal,
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error ?? "The request failed");
  return payload;
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong";
}

const sessionKey = "krikbuzz-session";
export function readSession(): Session | null {
  try {
    const stored = JSON.parse(localStorage.getItem(sessionKey) ?? "null") as Session | null;
    return stored?.token && stored.user ? stored : null;
  } catch {
    return null;
  }
}
export function saveSession(session: Session | null) {
  try {
    if (session) localStorage.setItem(sessionKey, JSON.stringify(session));
    else localStorage.removeItem(sessionKey);
  } catch {
    // The current tab can still use its in-memory session.
  }
}
