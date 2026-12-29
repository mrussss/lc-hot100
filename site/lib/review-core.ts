// 艾宾浩斯复习的纯逻辑：不依赖 React / DOM，网站和测试共用。
// 间隔按上一次复习的天数计算：1 → 3 → 7 → 15 → 30 天；完成 30 天这一档算掌握。

export const REVIEW_ALGORITHM = "ebbinghaus-1-3-7-15-30";
export const REVIEW_INTERVALS = [1, 3, 7, 15, 30] as const;
export const REVIEW_STAGE_LABELS = ["第 1 天", "第 3 天", "第 7 天", "第 15 天", "第 30 天"] as const;

export type ReviewRating = "again" | "hint" | "hard" | "good";

export const REVIEW_RATINGS: {
  id: ReviewRating;
  label: string;
  short: string;
  color: "danger" | "warning" | "accent" | "success";
}[] = [
  { id: "again", label: "完全不会", short: "明天重学", color: "danger" },
  { id: "hint", label: "需要提示", short: "降一档，明天再来", color: "warning" },
  { id: "hard", label: "独立完成，但不熟", short: "缩短间隔再练", color: "accent" },
  { id: "good", label: "熟练独立完成", short: "进入下一档", color: "success" },
];

export interface ReviewHistoryEntry {
  at: string;
  rating: ReviewRating;
  levelBefore: number;
  levelAfter: number;
  dueAt: string | null;
}

export interface ReviewItem {
  problemId: number;
  /** 当前档位的下标：0=第 1 天，1=第 3 天……4=第 30 天。 */
  level: number;
  dueAt: string | null;
  addedAt: string;
  lastReviewedOn: string | null;
  lastRating: ReviewRating | null;
  reviews: number;
  lapses: number;
  goodStreak: number;
  mastered: boolean;
  history: ReviewHistoryEntry[];
}

export interface ReviewState {
  version: 1;
  algorithm: typeof REVIEW_ALGORITHM;
  updatedAt: string;
  intervals: number[];
  items: Record<string, ReviewItem>;
}

export interface ReviewCounts {
  due: number;
  upcoming: number;
  mastered: number;
  tracked: number;
  reviewedToday: number;
}

const DAY_MS = 86_400_000;

export function emptyReviewState(): ReviewState {
  return {
    version: 1,
    algorithm: REVIEW_ALGORITHM,
    updatedAt: new Date(0).toISOString(),
    intervals: [...REVIEW_INTERVALS],
    items: {},
  };
}

export function dateKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function parseDateKey(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function isDateKey(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = parseDateKey(value);
  return !Number.isNaN(date.getTime()) && dateKey(date) === value;
}

export function addDays(key: string, days: number): string {
  const date = parseDateKey(key);
  date.setDate(date.getDate() + days);
  return dateKey(date);
}

/** b - a，按日历日计算（不受时分秒/夏令时影响）。 */
export function dayDiff(a: string, b: string): number {
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / DAY_MS);
}

export function isDue(item: ReviewItem, today: string): boolean {
  return !item.mastered && item.dueAt !== null && item.dueAt <= today;
}

export function currentIntervalDays(item: ReviewItem): number {
  return REVIEW_INTERVALS[Math.min(Math.max(0, item.level), REVIEW_INTERVALS.length - 1)];
}

function normalizeRating(value: unknown): ReviewRating | null {
  return value === "again" || value === "hint" || value === "hard" || value === "good" ? value : null;
}

function normalizeHistory(value: unknown): ReviewHistoryEntry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const x = entry as Partial<ReviewHistoryEntry>;
    const rating = normalizeRating(x.rating);
    if (!rating || typeof x.at !== "string") return [];
    return [{
      at: x.at,
      rating,
      levelBefore: Math.min(REVIEW_INTERVALS.length - 1, Math.max(0, Number(x.levelBefore) || 0)),
      levelAfter: Math.min(REVIEW_INTERVALS.length - 1, Math.max(0, Number(x.levelAfter) || 0)),
      dueAt: isDateKey(x.dueAt) ? x.dueAt : null,
    }];
  }).slice(-80);
}

/** 读出 localStorage / GitHub 上的数据时做一次清洗，坏字段不把页面带崩。 */
export function normalizeReviewState(value: unknown): ReviewState {
  const base = emptyReviewState();
  if (!value || typeof value !== "object") return base;
  const raw = value as Partial<ReviewState>;
  const items: Record<string, ReviewItem> = {};
  if (raw.items && typeof raw.items === "object" && !Array.isArray(raw.items)) {
    for (const [key, rawItem] of Object.entries(raw.items)) {
      if (!/^\d+$/.test(key) || !rawItem || typeof rawItem !== "object") continue;
      const x = rawItem as Partial<ReviewItem>;
      const id = Number(key);
      const level = Math.min(REVIEW_INTERVALS.length - 1, Math.max(0, Math.trunc(Number(x.level) || 0)));
      const mastered = x.mastered === true;
      items[key] = {
        problemId: id,
        level,
        dueAt: mastered ? null : isDateKey(x.dueAt) ? x.dueAt : null,
        addedAt: isDateKey(x.addedAt) ? x.addedAt : dateKey(),
        lastReviewedOn: isDateKey(x.lastReviewedOn) ? x.lastReviewedOn : null,
        lastRating: normalizeRating(x.lastRating),
        reviews: Math.max(0, Math.trunc(Number(x.reviews) || 0)),
        lapses: Math.max(0, Math.trunc(Number(x.lapses) || 0)),
        goodStreak: Math.max(0, Math.trunc(Number(x.goodStreak) || 0)),
        mastered,
        history: normalizeHistory(x.history),
      };
    }
  }
  return {
    ...base,
    updatedAt: typeof raw.updatedAt === "string" && Number.isFinite(Date.parse(raw.updatedAt)) ? raw.updatedAt : base.updatedAt,
    items,
  };
}

/** 学完一题后加入计划：明天进行第 1 次复习。 */
export function addReviewItem(state: ReviewState, problemId: number, now = new Date()): ReviewState {
  if (state.items[String(problemId)]) return state;
  const today = dateKey(now);
  return {
    ...state,
    updatedAt: now.toISOString(),
    items: {
      ...state.items,
      [String(problemId)]: {
        problemId,
        level: 0,
        dueAt: addDays(today, REVIEW_INTERVALS[0]),
        addedAt: today,
        lastReviewedOn: null,
        lastRating: null,
        reviews: 0,
        lapses: 0,
        goodStreak: 0,
        mastered: false,
        history: [],
      },
    },
  };
}

export function removeReviewItem(state: ReviewState, problemId: number, now = new Date()): ReviewState {
  if (!state.items[String(problemId)]) return state;
  const items = { ...state.items };
  delete items[String(problemId)];
  return { ...state, updatedAt: now.toISOString(), items };
}

/**
 * 自评后的调度规则：
 * - 熟练：升一档；已经在第 30 天档时标记掌握。
 * - 独立但生疏：不升档，把当前间隔缩短到一半（至少 1 天）再练。
 * - 需要提示：降一档，明天再复习。
 * - 完全不会：回到第 1 天档，明天重学。
 */
export function rateReviewItem(state: ReviewState, problemId: number, rating: ReviewRating, now = new Date()): ReviewState {
  const previous = state.items[String(problemId)];
  if (!previous) return state;
  const today = dateKey(now);
  const levelBefore = previous.level;
  let level = previous.level;
  let mastered = false;
  let dueAt: string | null;

  if (rating === "good") {
    if (previous.mastered) {
      mastered = true;
      dueAt = null;
    } else if (level >= REVIEW_INTERVALS.length - 1) {
      mastered = true;
      dueAt = null;
    } else {
      level += 1;
      dueAt = addDays(today, REVIEW_INTERVALS[level]);
    }
  } else if (rating === "hard") {
    const days = Math.max(1, Math.ceil(REVIEW_INTERVALS[level] / 2));
    dueAt = addDays(today, days);
  } else if (rating === "hint") {
    level = Math.max(0, level - 1);
    dueAt = addDays(today, 1);
  } else {
    level = 0;
    dueAt = addDays(today, 1);
  }

  const next: ReviewItem = {
    ...previous,
    level,
    dueAt,
    mastered,
    lastReviewedOn: today,
    lastRating: rating,
    reviews: previous.reviews + 1,
    lapses: previous.lapses + (rating === "again" ? 1 : 0),
    goodStreak: rating === "good" ? previous.goodStreak + 1 : 0,
    history: [
      ...previous.history,
      { at: now.toISOString(), rating, levelBefore, levelAfter: level, dueAt },
    ].slice(-80),
  };
  return { ...state, updatedAt: now.toISOString(), items: { ...state.items, [String(problemId)]: next } };
}

export function getReviewCounts(state: ReviewState, today = dateKey()): ReviewCounts {
  const counts: ReviewCounts = { due: 0, upcoming: 0, mastered: 0, tracked: 0, reviewedToday: 0 };
  for (const item of Object.values(state.items)) {
    counts.tracked += 1;
    if (item.mastered) counts.mastered += 1;
    else if (isDue(item, today)) counts.due += 1;
    else counts.upcoming += 1;
    if (item.lastReviewedOn === today) counts.reviewedToday += 1;
  }
  return counts;
}

export function dueItems(state: ReviewState, today = dateKey()): ReviewItem[] {
  return Object.values(state.items)
    .filter((item) => isDue(item, today))
    .sort((a, b) => (a.dueAt ?? "").localeCompare(b.dueAt ?? "") || a.problemId - b.problemId);
}

export function nextDueDate(state: ReviewState): string | null {
  const dates = Object.values(state.items)
    .filter((item) => !item.mastered && item.dueAt)
    .map((item) => item.dueAt as string)
    .sort();
  return dates[0] ?? null;
}
