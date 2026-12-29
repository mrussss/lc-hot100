// Browser side of the local CodingDance study bridge. The bridge is a tiny Node process
// on 127.0.0.1:8791; it owns the Git checkout and never exposes credentials to the page.
import type { ReviewRating, ReviewState } from "@/lib/review-core";

export const LOCAL_SYNC_URL = "http://127.0.0.1:8791";

export interface BridgeHealth {
  ok: boolean;
  service: string;
  repo: { slug: string; url: string; branch: string; headBranch: string | null };
  workdir: string;
  autoPush: boolean;
  lastSync: { at: string | null; status: string; message: string };
}

export interface LocalSolutionResult {
  ok: true;
  changed: boolean;
  commit: string | null;
  commitUrl: string | null;
  pushed: boolean;
  pendingPush: boolean;
  pushSkipped?: boolean;
  pushError?: string;
  file: string;
  savedAt: string;
}

export interface LocalReviewResult {
  ok: true;
  changed: boolean;
  commit: string | null;
  commitUrl: string | null;
  pushed: boolean;
  pendingPush: boolean;
  pushSkipped?: boolean;
  pushError?: string;
  savedAt: string;
}

export type ReviewSyncAction =
  | { type: "add"; problemId: number }
  | { type: "remove"; problemId: number }
  | { type: "rate"; problemId: number; rating: ReviewRating }
  | { type: "sync" };

async function request<T>(path: string, init: RequestInit = {}, timeoutMs = 5000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${LOCAL_SYNC_URL}${path}`, {
      ...init,
      cache: "no-store",
      signal: controller.signal,
      headers: { "Content-Type": "application/json", ...(init.headers ?? {}) },
    });
    const body = (await response.json().catch(() => ({}))) as T & { error?: string };
    if (!response.ok) throw new Error(body.error || `本地同步桥返回 ${response.status}`);
    return body;
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw new Error("本地同步桥没有响应");
    if (error instanceof TypeError) throw new Error("连不上本地同步桥（请确认 8791 端口服务在运行）");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchBridgeHealth(): Promise<BridgeHealth> {
  return request<BridgeHealth>("/api/health", {}, 2500);
}

export async function loadRemoteReviewState(): Promise<ReviewState> {
  return request<ReviewState>("/api/review");
}

export async function pushRemoteReviewState(state: ReviewState, action: ReviewSyncAction): Promise<LocalReviewResult> {
  return request<LocalReviewResult>("/api/review", {
    method: "PUT",
    body: JSON.stringify({ state, action }),
  }, 60_000);
}

export async function saveSolutionToBridge(input: {
  problemId: number;
  lang: string;
  mode: string;
  code: string;
}): Promise<LocalSolutionResult> {
  return request<LocalSolutionResult>("/api/solution", {
    method: "POST",
    body: JSON.stringify(input),
  }, 60_000);
}

export async function loadSolutionFromBridge(problemId: number, lang: string, mode: string): Promise<{ exists: boolean; code?: string; updatedAt?: string; file?: string }> {
  const q = new URLSearchParams({ problemId: String(problemId), lang, mode });
  return request<{ exists: boolean; code?: string; updatedAt?: string; file?: string }>(`/api/solution?${q}`);
}
