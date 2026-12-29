"use client";

// 艾宾浩斯复习的状态层：浏览器 localStorage 先落盘，再经本地同步桥写进 mrussss/lc-hot100。
// 没有同步桥时仍可在当前浏览器里使用，只是数据停留在 localStorage。
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

import {
  addReviewItem,
  dateKey,
  dueItems,
  emptyReviewState,
  getReviewCounts,
  normalizeReviewState,
  rateReviewItem,
  removeReviewItem,
  type ReviewCounts,
  type ReviewItem,
  type ReviewRating,
  type ReviewState,
} from "@/lib/review-core";
import {
  fetchBridgeHealth,
  loadRemoteReviewState,
  pushRemoteReviewState,
  type BridgeHealth,
  type ReviewSyncAction,
} from "@/lib/local-sync";

const STORAGE_KEY = "hot100:review:v1";

type ReviewSync =
  | { phase: "idle" }
  | { phase: "saving" }
  | { phase: "saved"; at: number; message: string; pushed?: boolean; pendingPush?: boolean; commit?: string | null; commitUrl?: string | null }
  | { phase: "error"; at: number; message: string }
  | { phase: "offline"; message: string };

interface Ctx {
  ready: boolean;
  state: ReviewState;
  today: string;
  counts: ReviewCounts;
  due: ReviewItem[];
  bridge: BridgeHealth | null;
  sync: ReviewSync;
  itemOf: (problemId: number) => ReviewItem | undefined;
  add: (problemId: number) => void;
  remove: (problemId: number) => void;
  /** 返回评分后的题目；评分时立刻更新状态，网络同步在后台排队。 */
  rate: (problemId: number, rating: ReviewRating) => ReviewItem | null;
}

const ReviewCtx = createContext<Ctx | null>(null);

function readLocalState(): ReviewState | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? normalizeReviewState(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function writeLocalState(state: ReviewState) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* 存储不可用就只保留当前会话里的状态 */
  }
}

export function ReviewProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<ReviewState>(() => emptyReviewState());
  const [ready, setReady] = useState(false);
  const [today, setToday] = useState(() => dateKey());
  const [bridge, setBridge] = useState<BridgeHealth | null>(null);
  const [sync, setSync] = useState<ReviewSync>({ phase: "idle" });
  const stateRef = useRef(state);
  const mountedRef = useRef(true);
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  const saveSeq = useRef(0);

  const store = useCallback((next: ReviewState) => {
    stateRef.current = next;
    setState(next);
    writeLocalState(next);
  }, []);

  const persist = useCallback((next: ReviewState, action: ReviewSyncAction) => {
    const seq = ++saveSeq.current;
    setSync({ phase: "saving" });
    saveChain.current = saveChain.current.catch(() => {}).then(async () => {
      try {
        const res = await pushRemoteReviewState(next, action);
        if (!mountedRef.current || seq !== saveSeq.current) return;
        const message = res.pushed
          ? res.changed
            ? "已保存到本地并提交到 GitHub"
            : "已是最新，未产生新提交"
          : res.pendingPush
            ? "已保存到本地，GitHub 推送待重试"
            : "已保存到本地";
        setSync({
          phase: "saved",
          at: Date.now(),
          message,
          pushed: res.pushed,
          pendingPush: res.pendingPush,
          commit: res.commit,
          commitUrl: res.commitUrl,
        });
      } catch (error) {
        if (!mountedRef.current || seq !== saveSeq.current) return;
        setSync({ phase: "error", at: Date.now(), message: error instanceof Error ? error.message : String(error) });
      }
    });
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const local = readLocalState();
    if (local) store(local);
    setReady(true);

    let alive = true;
    (async () => {
      try {
        const health = await fetchBridgeHealth();
        if (!alive) return;
        setBridge(health);
        if (!health.ok) {
          setSync({ phase: "offline", message: "本地同步桥找不到数据仓库" });
          return;
        }
        const remote = normalizeReviewState(await loadRemoteReviewState());
        if (!alive) return;
        const current = stateRef.current;
        const remoteTime = Date.parse(remote.updatedAt) || 0;
        const localTime = Date.parse(current.updatedAt) || 0;
        if (remoteTime > localTime) {
          store(remote);
          setSync({ phase: "saved", at: Date.now(), message: "已从 GitHub 载入复习计划", pushed: true });
        } else if (localTime > remoteTime) {
          persist(current, { type: "sync" });
        } else if (Object.keys(current.items).length || Object.keys(remote.items).length) {
          setSync({ phase: "idle" });
        }
      } catch (error) {
        if (!alive) return;
        setSync({ phase: "offline", message: error instanceof Error ? error.message : String(error) });
      }
    })();

    const dayTimer = setInterval(() => setToday(dateKey()), 60_000);
    const onStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY) return;
      const next = readLocalState();
      if (next) {
        stateRef.current = next;
        setState(next);
      }
    };
    window.addEventListener("storage", onStorage);
    return () => {
      alive = false;
      mountedRef.current = false;
      clearInterval(dayTimer);
      window.removeEventListener("storage", onStorage);
    };
  }, [persist, store]);

  const counts = useMemo(() => getReviewCounts(state, today), [state, today]);
  const due = useMemo(() => dueItems(state, today), [state, today]);
  const itemOf = useCallback((problemId: number) => state.items[String(problemId)], [state.items]);

  const add = useCallback((problemId: number) => {
    const next = addReviewItem(stateRef.current, problemId);
    if (next === stateRef.current) return;
    store(next);
    persist(next, { type: "add", problemId });
  }, [persist, store]);

  const remove = useCallback((problemId: number) => {
    const next = removeReviewItem(stateRef.current, problemId);
    if (next === stateRef.current) return;
    store(next);
    persist(next, { type: "remove", problemId });
  }, [persist, store]);

  const rate = useCallback((problemId: number, rating: ReviewRating) => {
    const next = rateReviewItem(stateRef.current, problemId, rating);
    if (next === stateRef.current) return null;
    store(next);
    persist(next, { type: "rate", problemId, rating });
    return next.items[String(problemId)] ?? null;
  }, [persist, store]);

  const value = useMemo<Ctx>(() => ({
    ready, state, today, counts, due, bridge, sync, itemOf, add, remove, rate,
  }), [ready, state, today, counts, due, bridge, sync, itemOf, add, remove, rate]);
  return <ReviewCtx.Provider value={value}>{children}</ReviewCtx.Provider>;
}

export function useReview(): Ctx {
  const value = useContext(ReviewCtx);
  if (!value) throw new Error("useReview 要放在 ReviewProvider 里面用");
  return value;
}
