"use client";

import { Button, Card, SearchField } from "@heroui/react";
import clsx from "clsx";
import NextLink from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";

import { ChevronDown, ChevronRight, DocIcon, EyeIcon, PlayIcon, ExternalIcon } from "@/components/icons";
import { LevelPixels, PixelTitle } from "@/components/pixel";
import { LevelChip, TierChip, TopicChip } from "@/components/tags";
import { KPIGroup, Segment } from "@/components/ui";
import { ForgettingCurve } from "@/components/review/forgetting-curve";
import { apiPath, localePath, tierInfo, useLocale } from "@/lib/i18n";
import { codeIn, langLabel, langsFor } from "@/lib/langs";
import { usePrefs } from "@/lib/prefs";
import { useReview } from "@/lib/review";
import {
  REVIEW_INTERVALS,
  REVIEW_RATINGS,
  REVIEW_STAGE_LABELS,
  dayDiff,
  dueItems,
  isDue,
  rateReviewItem,
  type ReviewItem,
  type ReviewRating,
} from "@/lib/review-core";
import type { IndexData, ProblemDetail, ProblemSummary, Tier } from "@/lib/types";
import { LEVEL_ORDER, TIER_ORDER, byImportance } from "@/lib/types";
import { useApi } from "@/lib/use-api";

const RATING_TONE: Record<ReviewRating, { border: string; dot: string; text: string }> = {
  again: { border: "border-danger/30 hover:border-danger hover:bg-danger/5", dot: "bg-danger", text: "text-danger" },
  hint: { border: "border-warning/35 hover:border-warning hover:bg-warning/5", dot: "bg-warning", text: "text-warning" },
  hard: { border: "border-accent/30 hover:border-accent hover:bg-accent/5", dot: "bg-accent", text: "text-accent" },
  good: { border: "border-success/35 hover:border-success hover:bg-success/5", dot: "bg-success", text: "text-success" },
};
const REVIEW_STAGE_LABELS_EN = ["Day 1", "Day 3", "Day 7", "Day 15", "Day 30"] as const;

function reviewStageLabel(level: number, isEn: boolean): string {
  const index = Math.min(Math.max(0, level), REVIEW_STAGE_LABELS.length - 1);
  return isEn ? REVIEW_STAGE_LABELS_EN[index] : REVIEW_STAGE_LABELS[index];
}

function dueText(item: ReviewItem, today: string, isEn: boolean): string {
  if (item.mastered) return isEn ? "Mastered" : "已掌握";
  if (!item.dueAt) return isEn ? "No date" : "未安排";
  const diff = dayDiff(today, item.dueAt);
  if (diff < 0) return isEn ? `${-diff}d overdue` : `逾期 ${-diff} 天`;
  if (diff === 0) return isEn ? "Due today" : "今天到期";
  if (diff === 1) return isEn ? "Tomorrow" : "明天";
  return isEn ? `In ${diff} days` : `${diff} 天后`;
}

function StageDots({ item }: { item: ReviewItem }) {
  return (
    <span aria-label={`复习档位 ${item.level + 1} / ${REVIEW_INTERVALS.length}`} className="inline-flex items-center gap-1">
      {REVIEW_INTERVALS.map((_, index) => (
        <span
          className="h-1.5 w-4 rounded-full"
          key={index}
          style={{
            background: item.mastered || index < item.level
              ? "var(--success)"
              : index === item.level
                ? "var(--accent)"
                : "color-mix(in oklch, var(--foreground) 12%, transparent)",
          }}
        />
      ))}
    </span>
  );
}

function ProblemLink({ problem, locale, children, className }: { problem: ProblemSummary; locale: "zh" | "en"; children?: React.ReactNode; className?: string }) {
  return (
    <NextLink
      className={className ?? "text-foreground no-underline transition-colors hover:text-accent"}
      href={localePath(`/p/${problem.id}/`, locale)}
      prefetch={false}
    >
      {children ?? `${problem.id}. ${problem.name}`}
    </NextLink>
  );
}

function ReviewSession({
  item,
  problem,
  locale,
  isEn,
  today,
  onRate,
  onClose,
}: {
  item: ReviewItem;
  problem: ProblemSummary;
  locale: "zh" | "en";
  isEn: boolean;
  today: string;
  onRate: (rating: ReviewRating) => void;
  onClose: () => void;
}) {
  const [revealed, setRevealed] = useState(false);
  const [detail, setDetail] = useState<ProblemDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const { langs: preferred } = usePrefs();

  useEffect(() => {
    const controller = new AbortController();
    setDetail(null);
    setDetailError(null);
    fetch(apiPath(`/api/problem/${item.problemId}`, locale), { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        const json = (await response.json().catch(() => ({}))) as ProblemDetail & { error?: string };
        if (!response.ok) throw new Error(json.error || `HTTP ${response.status}`);
        setDetail(json);
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        setDetailError(error instanceof Error ? error.message : String(error));
      });
    return () => controller.abort();
  }, [item.problemId, locale]);

  const spec = detail?.spec;
  const standard = spec?.codes?.[0];
  const lang = standard ? langsFor(standard, preferred).langs[0] : "python";
  const code = standard ? codeIn(standard, lang)?.code : null;
  const overdue = item.dueAt ? Math.max(0, dayDiff(item.dueAt, today)) : 0;

  return (
    <Card className="gap-0 overflow-hidden border-accent/30 p-0" id="review-session">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-separator bg-accent/5 px-5 py-3">
        <div className="flex items-center gap-2 font-mono text-[11px] text-muted">
          <span className="size-2 rounded-full bg-accent" />
          {isEn ? "REVIEW IN PROGRESS" : "正在复习"}
          <span className="text-accent">·</span>
          <span>{reviewStageLabel(item.level, isEn)}</span>
          {overdue > 0 && <span className="text-danger">· {isEn ? `${overdue}d overdue` : `逾期 ${overdue} 天`}</span>}
        </div>
        <button className="text-xs text-muted transition-colors hover:text-foreground" onClick={onClose} type="button">
          {isEn ? "End session" : "结束本次复习"}
        </button>
      </div>
      <div className="flex flex-col gap-5 p-5 sm:p-7">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-2">
            <span className="font-pixel text-[10px] tracking-wider text-muted">QUESTION #{item.problemId}</span>
            <h2 className="text-2xl font-extrabold tracking-tight sm:text-3xl">
              <ProblemLink problem={problem} locale={locale}>{problem.id}. {problem.name}</ProblemLink>
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              <LevelChip level={problem.level} />
              <TopicChip topic={problem.topic} />
              <TierChip tier={problem.tier} />
              <span className="ms-1 inline-flex items-center gap-2 text-xs text-muted">
                <StageDots item={item} />
                {reviewStageLabel(item.level, isEn)}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <NextLink className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-muted no-underline transition-colors hover:text-accent" href={localePath(`/p/${item.problemId}/#demo`, locale)} prefetch={false}>
              <PlayIcon height={13} width={13} /> {isEn ? "Animation" : "看动画"}
            </NextLink>
            <NextLink className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-muted no-underline transition-colors hover:text-accent" href={localePath(`/p/${item.problemId}/#solution`, locale)} prefetch={false}>
              <DocIcon height={13} width={13} /> {isEn ? "Full solution" : "完整题解"}
            </NextLink>
          </div>
        </div>

        {!revealed ? (
          <div className="flex flex-col items-center gap-4 rounded-2xl border border-dashed border-border bg-surface-secondary/40 px-5 py-8 text-center">
            <span className="font-pixel text-[11px] tracking-[0.2em] text-accent">ACTIVE RECALL</span>
            <p className="max-w-xl text-sm leading-6 text-muted">
              {isEn
                ? "Close the answer. Recall the key observation, the invariant and the code shape from memory first. Then reveal and compare."
                : "先合上答案：在纸上或心里回忆核心观察、关键变量和代码结构。想清楚之后再展开对照，别直接翻答案。"}
            </p>
            <Button onPress={() => setRevealed(true)} size="sm" variant="primary">
              <EyeIcon height={14} width={14} /> {isEn ? "Reveal idea & answer" : "显示思路与答案"}
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {detailError ? (
              <p className="text-sm text-danger">{isEn ? "Could not load the explanation." : "讲解加载失败。"} <ProblemLink problem={problem} locale={locale}>{isEn ? "Open the full page →" : "去题目页查看 →"}</ProblemLink></p>
            ) : !spec ? (
              <p className="text-sm text-muted">{isEn ? "Loading explanation..." : "正在装载讲解与代码…"}</p>
            ) : (
              <>
                <section className="flex flex-col gap-2">
                  <h3 className="font-pixel text-[11px] tracking-[0.18em] text-accent">{isEn ? "IDEA" : "核心思路"}</h3>
                  <p className="text-[15px] leading-7">{spec.lede}</p>
                  {spec.points?.slice(0, 3).map((point, index) => (
                    <div className="flex gap-2 text-sm leading-6 text-muted" key={index}>
                      <span aria-hidden className="mt-2 size-1.5 shrink-0 rounded-full bg-accent/60" />
                      <span><strong className="font-medium text-foreground">{point.t}：</strong><span dangerouslySetInnerHTML={{ __html: point.body }} /></span>
                    </div>
                  ))}
                </section>
                <section className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-pixel text-[11px] tracking-[0.18em] text-accent">{isEn ? "ANSWER TO MEMORIZE" : "可直接背诵的解法"}</h3>
                    <span className="rounded-full border border-border px-2 py-0.5 font-mono text-[10px] text-muted">{standard?.t ?? "—"} · {langLabel(lang)}</span>
                  </div>
                  <pre className="m-0 overflow-x-auto rounded-2xl border border-border bg-surface p-4 font-mono text-[12px] leading-6"><code>{code ?? (isEn ? "No code for this language." : "这种语言没有代码。")}</code></pre>
                </section>
              </>
            )}
          </div>
        )}

        <div className="flex flex-col gap-3 border-t border-separator pt-4">
          {!revealed ? (
            <p className="text-xs text-muted">{isEn ? "Think first, then reveal. Rating unlocks after you reveal." : "先回忆，再展开。展开后再按真实情况自评。"}</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-medium">{isEn ? "How well did you recall it?" : "这次回忆得怎么样？"}</span>
                <span className="text-[11px] text-muted">{isEn ? "Your rating decides the next review date." : "你的选择会自动决定下次复习日期"}</span>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {REVIEW_RATINGS.map((rating) => {
                  const tone = RATING_TONE[rating.id];
                  return (
                    <button
                      className={clsx("flex items-center gap-3 rounded-2xl border bg-surface px-4 py-3 text-left transition-colors", tone.border)}
                      key={rating.id}
                      onClick={() => onRate(rating.id)}
                      type="button"
                    >
                      <span className={clsx("size-2.5 shrink-0 rounded-full", tone.dot)} />
                      <span className="flex min-w-0 flex-col">
                        <span className={clsx("text-sm font-medium", tone.text)}>{isEn ? ({ again: "Completely forgot", hint: "Needed a hint", hard: "Solved, but shaky", good: "Solved confidently" }[rating.id]) : rating.label}</span>
                        <span className="text-xs text-muted">{isEn ? ({ again: "Back to day 1", hint: "One level down, tomorrow", hard: "Shorten the interval", good: "Move up one level" }[rating.id]) : rating.short}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </Card>
  );
}

function ReviewKpi({ title, value }: { title: string; value: number }) {
  return (
    <Card className="kpi" data-slot="kpi">
      <div className="kpi__header" data-slot="kpi-header">
        <div className="kpi__title" data-slot="kpi-title">{title}</div>
      </div>
      <div className="kpi__content" data-slot="kpi-content">
        <div className="kpi__value" data-slot="kpi-value">{value}</div>
      </div>
    </Card>
  );
}

function ReviewHeading({ index, title, meta }: { index: string; title: string; meta?: string }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="font-pixel text-[10px] tracking-[0.16em] text-accent">{index}</span>
      <h2 className="text-lg font-bold tracking-tight">{title}</h2>
      <span aria-hidden className="hidden h-px min-w-6 flex-1 bg-separator sm:block" />
      {meta && <span className="ms-auto font-mono text-[11px] text-muted sm:ms-0">{meta}</span>}
    </div>
  );
}

type ReviewGroupBy = "tier" | "level" | "topic";
type ReviewStatusFilter = "all" | "due" | "upcoming";
type ReviewRow = { item: ReviewItem; problem: ProblemSummary };

function reviewGroupMeta(groupBy: ReviewGroupBy, key: string, locale: "zh" | "en") {
  if (groupBy === "tier") {
    const meta = tierInfo(key as Tier, locale);
    return { title: meta.label, desc: meta.desc };
  }
  if (groupBy === "level") {
    return { title: locale === "en" ? ({ 简单: "Easy", 中等: "Medium", 困难: "Hard" }[key] ?? key) : key, desc: undefined };
  }
  return { title: key, desc: undefined };
}

function ReviewGroupHeading({ title, count, desc }: { title: string; count: number; desc?: string }) {
  return (
    <div className="flex items-baseline gap-3">
      <h2 className="text-lg font-bold">{title}</h2>
      <span className="chip chip--default chip--sm chip--secondary" data-slot="chip">
        <span className="chip__label" data-slot="chip-label">{count}</span>
      </span>
      {desc && <span className="hidden text-sm text-muted sm:inline">{desc}</span>}
    </div>
  );
}

function ReviewProblemCard({
  row,
  locale,
  isEn,
  today,
  active,
  onReview,
  onRemove,
}: {
  row: ReviewRow;
  locale: "zh" | "en";
  isEn: boolean;
  today: string;
  active: boolean;
  onReview: (problemId: number) => void;
  onRemove: (problemId: number) => void;
}) {
  const { item, problem } = row;
  const due = isDue(item, today);
  const overdue = item.dueAt ? Math.max(0, -dayDiff(today, item.dueAt)) : 0;
  const statusTone = overdue > 0 ? "text-danger" : due ? "text-accent" : "text-muted";
  const dotTone = overdue > 0 ? "bg-danger" : due ? "bg-accent" : "bg-foreground/40";
  const nextHint = item.mastered
    ? (isEn ? "Mastered · no next review" : "已掌握 · 无需再排期")
    : item.dueAt
    ? (isEn ? `${reviewStageLabel(item.level, true)} · next review ${item.dueAt}` : `${REVIEW_STAGE_LABELS[item.level]} · 下次复习 ${item.dueAt}`)
      : (isEn ? "Next review: not scheduled" : "下次复习：未安排");

  return (
    <div className={clsx("group relative h-full rounded-3xl", active && "ring-2 ring-accent/50")} data-review-card={problem.id}>
      <div className={clsx("card card--default relative flex h-full min-h-[172px] flex-col gap-3 p-4 transition duration-200 group-hover:-translate-y-0.5 group-hover:border-accent/30 group-hover:shadow-lg", active && "border-accent/50")}>
        <div className="flex items-center justify-between gap-2">
          <span className="font-pixel text-[11px] tracking-wider text-muted">#{problem.id}</span>
          <span className={clsx("inline-flex items-center gap-1.5 font-mono text-[11px]", statusTone)}>
            <span aria-hidden className={clsx("size-1.5 rounded-[1px]", dotTone)} />
            {dueText(item, today, isEn)}
          </span>
        </div>
        <ProblemLink
          className="text-[15px] font-semibold leading-snug text-foreground no-underline transition-colors after:absolute after:inset-0 after:content-[''] group-hover:text-accent"
          locale={locale}
          problem={problem}
        >
          {problem.name}
        </ProblemLink>
        <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] leading-4 text-muted" data-review-next-hint>
          <span className="font-pixel text-[10px] tracking-wider text-accent/80">REVIEW</span>
          <span>{nextHint}</span>
        </span>
        <div className="mt-auto flex flex-wrap items-center gap-2">
          <LevelPixels level={problem.level} />
          <TopicChip topic={problem.topic} />
          <TierChip tier={problem.tier} />
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-separator/60 pt-2">
          <button
            className="relative z-10 inline-flex h-7 items-center gap-1 rounded-lg bg-accent/10 px-2 text-[11px] font-medium text-accent transition-colors hover:bg-accent/20"
            onClick={() => onReview(problem.id)}
            type="button"
          >
            {isEn ? (due ? "Review" : "Review early") : (due ? "复习" : "提前复习")}
            <span aria-hidden className="font-pixel text-[10px]">→</span>
          </button>
          <button
            className="relative z-10 inline-flex h-7 items-center rounded-lg px-2 text-[11px] text-muted transition-colors hover:bg-danger/10 hover:text-danger"
            onClick={() => onRemove(problem.id)}
            type="button"
          >
            {isEn ? "Remove" : "移出"}
          </button>
        </div>
      </div>
    </div>
  );
}

export function ReviewBoard() {
  const locale = useLocale();
  const isEn = locale === "en";
  const { ready, state, today, counts, bridge, sync, add, remove, rate } = useReview();
  const { data: index, error: indexError, loading: indexLoading } = useApi<IndexData>(apiPath("/api/problems", locale));
  const [activeId, setActiveId] = useState<number | null>(null);
  const [completed, setCompleted] = useState<{ id: number; rating: ReviewRating; item: ReviewItem } | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [listQuery, setListQuery] = useState("");
  const [reviewGroupBy, setReviewGroupBy] = useState<ReviewGroupBy>("tier");
  const [reviewFilter, setReviewFilter] = useState<ReviewStatusFilter>("all");
  const reviewSearchRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      const savedGroup = localStorage.getItem("hot100:review:groupBy");
      if (savedGroup === "tier" || savedGroup === "level" || savedGroup === "topic") setReviewGroupBy(savedGroup);
      const savedFilter = localStorage.getItem("hot100:review:status");
      if (savedFilter === "all" || savedFilter === "due" || savedFilter === "upcoming") setReviewFilter(savedFilter);
    } catch { /* 使用默认分组 */ }
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.key !== "/") return;
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || target.closest("input, textarea, select, [contenteditable]"))) return;
      event.preventDefault();
      reviewSearchRef.current?.querySelector("input")?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const changeReviewGroupBy = (next: ReviewGroupBy) => {
    setReviewGroupBy(next);
    try { localStorage.setItem("hot100:review:groupBy", next); } catch { /* 本次仍然有效 */ }
  };
  const changeReviewFilter = (next: ReviewStatusFilter) => {
    setReviewFilter(next);
    try { localStorage.setItem("hot100:review:status", next); } catch { /* 本次仍然有效 */ }
  };

  const byId = useMemo(() => new Map((index?.problems ?? []).map((problem) => [problem.id, problem])), [index]);
  const dueSorted = useMemo(() => {
    return dueItems(state, today)
      .map((item) => ({ item, problem: byId.get(item.problemId) }))
      .filter((row): row is { item: ReviewItem; problem: ProblemSummary } => !!row.problem)
      .sort((a, b) => (a.item.dueAt ?? "").localeCompare(b.item.dueAt ?? "") || byImportance(a.problem, b.problem));
  }, [state, today, byId]);
  const trackedSorted = useMemo(() => {
    return Object.values(state.items)
      .filter((item) => !item.mastered)
      .map((item) => ({ item, problem: byId.get(item.problemId) }))
      .filter((row): row is { item: ReviewItem; problem: ProblemSummary } => !!row.problem)
      .sort((a, b) => (a.item.dueAt ?? "9999-99-99").localeCompare(b.item.dueAt ?? "9999-99-99") || byImportance(a.problem, b.problem));
  }, [state, byId]);
  const masteredSorted = useMemo(() => {
    return Object.values(state.items)
      .filter((item) => item.mastered)
      .map((item) => ({ item, problem: byId.get(item.problemId) }))
      .filter((row): row is { item: ReviewItem; problem: ProblemSummary } => !!row.problem)
      .sort((a, b) => byImportance(a.problem, b.problem));
  }, [state, byId]);
  const reviewGroups = useMemo(() => {
    const q = listQuery.trim().toLowerCase();
    const shown = trackedSorted.filter(({ item, problem }) => {
      if (reviewFilter === "due" && !isDue(item, today)) return false;
      if (reviewFilter === "upcoming" && isDue(item, today)) return false;
      return !q || String(problem.id) === q || problem.name.toLowerCase().includes(q) || problem.topic.toLowerCase().includes(q);
    });
    const byDue = (a: ReviewRow, b: ReviewRow) =>
      (a.item.dueAt ?? "9999-99-99").localeCompare(b.item.dueAt ?? "9999-99-99") || byImportance(a.problem, b.problem);
    const make = (keys: readonly string[], pick: (problem: ProblemSummary) => string) =>
      keys
        .map((key) => ({ key, items: shown.filter((row) => pick(row.problem) === key).sort(byDue) }))
        .filter((group) => group.items.length > 0);
    if (reviewGroupBy === "tier") return make(TIER_ORDER, (problem) => problem.tier);
    if (reviewGroupBy === "level") return make(LEVEL_ORDER, (problem) => problem.level);
    const topicOrder = index?.topics?.length ? index.topics : Array.from(new Set(shown.map((row) => row.problem.topic)));
    return make(topicOrder, (problem) => problem.topic);
  }, [index, listQuery, reviewFilter, reviewGroupBy, today, trackedSorted]);
  const untracked = useMemo(() => {
    const q = listQuery.trim().toLowerCase();
    return (index?.problems ?? [])
      .filter((problem) => !state.items[String(problem.id)])
      .filter((problem) => !q || `${problem.id} ${problem.name} ${problem.topic}`.toLowerCase().includes(q))
      .sort(byImportance);
  }, [index, state.items, listQuery]);
  const untrackedGroups = useMemo(() => {
    const make = (keys: readonly string[], pick: (problem: ProblemSummary) => string) =>
      keys
        .map((key) => ({ key, items: untracked.filter((problem) => pick(problem) === key) }))
        .filter((group) => group.items.length > 0);
    if (reviewGroupBy === "tier") return make(TIER_ORDER, (problem) => problem.tier);
    if (reviewGroupBy === "level") return make(LEVEL_ORDER, (problem) => problem.level);
    const topicOrder = index?.topics?.length ? index.topics : Array.from(new Set(untracked.map((problem) => problem.topic)));
    return make(topicOrder, (problem) => problem.topic);
  }, [index, reviewGroupBy, untracked]);
  const untrackedTotal = useMemo(
    () => (index?.problems ?? []).filter((problem) => !state.items[String(problem.id)]).length,
    [index, state.items],
  );
  const activeRow = activeId ? { item: state.items[String(activeId)], problem: byId.get(activeId) } : null;

  useEffect(() => {
    if (activeId && !state.items[String(activeId)]) setActiveId(null);
  }, [activeId, state.items]);

  useEffect(() => {
    if (completed && !state.items[String(completed.id)]) setCompleted(null);
  }, [completed, state.items]);

  useEffect(() => {
    if (ready && index && Object.keys(state.items).length === 0) setAddOpen(true);
  }, [ready, index, state.items]);

  function scrollToSession() {
    window.setTimeout(() => document.getElementById("review-session")?.scrollIntoView({ behavior: "smooth", block: "start" }), 40);
  }

  function startReview(problemId: number) {
    setCompleted(null);
    setActiveId(problemId);
    scrollToSession();
  }

  function submitRating(rating: ReviewRating) {
    if (!activeId) return;
    const currentId = activeId;
    const nextState = rateReviewItem(state, currentId, rating);
    const next = dueItems(nextState, today)
      .filter((item) => item.problemId !== currentId)
      .map((item) => ({ item, problem: byId.get(item.problemId) }))
      .filter((row): row is { item: ReviewItem; problem: ProblemSummary } => !!row.problem)
      .sort((a, b) => (a.item.dueAt ?? "").localeCompare(b.item.dueAt ?? "") || byImportance(a.problem, b.problem))[0];
    const item = rate(currentId, rating);
    if (item) setCompleted({ id: currentId, rating, item });
    setActiveId(next?.item.problemId ?? null);
    if (next) scrollToSession();
  }

  const syncText = sync.phase === "saving"
    ? (isEn ? "Saving review state..." : "正在同步复习计划…")
    : sync.phase === "saved"
      ? sync.message
      : sync.phase === "error" || sync.phase === "offline"
        ? sync.message
        : bridge?.ok
          ? (isEn ? "Review changes sync automatically." : "复习评分会自动同步。")
          : (isEn ? "Connecting to local sync bridge..." : "正在连接本地同步桥…");
  const syncTone = sync.phase === "error" || sync.phase === "offline" ? "bg-warning" : sync.phase === "saving" ? "bg-accent" : "bg-success";
  const nextDate = trackedSorted[0]?.item.dueAt;
  const reviewListIsFiltered = trackedSorted.length > 0 && (listQuery.trim().length > 0 || reviewFilter !== "all");
  const stats = [
    { title: isEn ? "DUE TODAY" : "今日到期", value: counts.due },
    { title: isEn ? "IN PLAN" : "复习计划中", value: counts.tracked },
    { title: isEn ? "MASTERED" : "已掌握", value: counts.mastered },
    { title: isEn ? "DONE TODAY" : "今日已复习", value: counts.reviewedToday },
  ];

  return (
    <div className="flex flex-col gap-10 py-8 sm:py-10">
      <section>
        <div className="grid items-center gap-7 lg:grid-cols-[minmax(0,1.04fr)_minmax(0,0.96fr)]">
          <div className="flex flex-col gap-4">
            <span className="font-pixel text-[11px] tracking-[0.2em] text-accent">EBBINGHAUS · ACTIVE RECALL</span>
            <PixelTitle as="h1" cell={4} px={16} text={isEn ? "Spaced Review" : "艾宾浩斯复习"} weight={700} />
            <p className="max-w-2xl text-sm leading-6 text-muted">
              {isEn
                ? "Recall first, look at the answer second. Four honest ratings decide the next interval: 1 → 3 → 7 → 15 → 30 days."
                : "先回忆，再看答案。四档自评决定下一次见面；每答对一次，间隔就拉长一档。"}
            </p>
            <div className="flex flex-wrap items-center gap-3">
              {counts.due > 0 && (
                <Button onPress={() => startReview(dueSorted[0]?.item.problemId ?? dueItems(state, today)[0]?.problemId)} size="lg" variant="primary">
                  {isEn ? "Start today's review" : "开始今日复习"} · {counts.due}
                </Button>
              )}
              {counts.tracked === 0 && (
                <a className="group inline-flex items-center gap-2 rounded-xl border border-border px-3 py-2 text-sm text-muted no-underline transition-colors hover:border-accent/50 hover:text-accent" href="#review-add">
                  <span className="font-pixel text-accent">+</span>
                  {isEn ? "Add your first problem" : "添加第一道题"}
                  <span aria-hidden>↓</span>
                </a>
              )}
              {counts.tracked > 0 && counts.due === 0 && nextDate && (
                <span className="text-sm text-muted">{isEn ? `Queue clear · next due ${nextDate}` : `今日队列已清空 · 下次到期 ${nextDate}`}</span>
              )}
            </div>
          </div>
          <Card className="relative gap-0 overflow-hidden p-0">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-separator bg-surface-secondary/30 px-4 py-2.5">
              <span className="font-pixel text-[10px] tracking-[0.17em] text-accent">MEMORY CURVE</span>
              <span className="font-mono text-[10px] text-muted">1 → 3 → 7 → 15 → 30</span>
            </div>
            <div className="px-4 pb-2 pt-3 sm:px-5">
              <ForgettingCurve />
              <p className="mt-1 text-[11px] leading-5 text-muted">
                {isEn
                  ? "Each review lifts the curve and makes the next forgetting slower. This is a rhythm sketch, not a measurement of your memory."
                  : "每次复习让曲线回升，下一次遗忘会更慢。这是复习节奏示意，不是个人记忆实测数据。"}
              </p>
            </div>
          </Card>
        </div>
        <div className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-separator/70 pt-3 text-xs text-muted" role="status" aria-live="polite">
          <span className="inline-flex items-center gap-2"><span className={clsx("size-2 rounded-full", syncTone)} />{syncText}</span>
          {bridge?.repo && (
            <a className="inline-flex items-center gap-1 text-muted no-underline hover:text-accent" href={bridge.repo.url} rel="noopener noreferrer" target="_blank">
              <span className="font-mono">{bridge.repo.slug}</span><ExternalIcon height={12} width={12} />
            </a>
          )}
          {bridge?.autoPush === false && <span>· {isEn ? "GitHub push is off" : "GitHub 自动提交已关闭"}</span>}
        </div>
      </section>

      <section aria-label={isEn ? "Review statistics" : "复习统计"}>
        <KPIGroup className="max-md:hidden">
          {stats.flatMap((stat, index) => [
            ...(index ? [<KPIGroup.Separator key={`sep-${index}`} />] : []),
            <ReviewKpi key={stat.title} title={stat.title} value={stat.value} />,
          ])}
        </KPIGroup>
        <Card className="grid grid-cols-2 gap-0 p-0 md:hidden">
          {stats.map((stat, index) => (
            <div className={clsx("flex min-w-0 flex-col gap-1 px-3 py-3", index % 2 === 1 && "border-l border-separator", index >= 2 && "border-t border-separator")} key={stat.title}>
              <span className="font-pixel text-[10px] tracking-wider text-muted">{stat.title}</span>
              <span className="text-2xl font-semibold leading-none tabular-nums">{stat.value}</span>
            </div>
          ))}
        </Card>
      </section>

      {completed && (
        <Card className="flex-row flex-wrap items-center justify-between gap-3 border-success/30 bg-success/5 px-4 py-3">
          <p className="m-0 text-sm">
            <span className="font-semibold">#{completed.id}</span>{" "}
            {isEn ? "rated" : "已自评"}：{isEn ? ({ again: "Completely forgot", hint: "Needed a hint", hard: "Shaky", good: "Confident" }[completed.rating]) : REVIEW_RATINGS.find((x) => x.id === completed.rating)?.label}。
            {" "}
            {completed.item.mastered
              ? (isEn ? "Marked as mastered." : "这一轮完成，已标记为「已掌握」。")
              : (isEn ? `Next review: ${completed.item.dueAt}` : `下次复习：${completed.item.dueAt}（${dueText(completed.item, today, false)}）`)}
          </p>
          <span className="font-mono text-xs text-muted">{dueText(completed.item, today, isEn)}</span>
        </Card>
      )}

      {activeRow?.item && activeRow.problem && (
        <ReviewSession
          isEn={isEn}
          item={activeRow.item}
          key={activeRow.item.problemId}
          locale={locale}
          onClose={() => setActiveId(null)}
          onRate={submitRating}
          problem={activeRow.problem}
          today={today}
        />
      )}

      <section className="flex flex-col gap-5">
        <div className="flex flex-col gap-2">
          <ReviewHeading index="01 / PLAN" meta={`${counts.tracked} ${isEn ? "tracked" : "道在计划中"}`} title={isEn ? "My review plan" : "我的复习计划"} />
          <p className="text-xs text-muted">{isEn ? "Search or group by priority, difficulty, or topic — for the plan and the available problems below. Ratings change the next date automatically." : "可以搜索，也可以按重要程度、难度、题型分组；同时作用于复习计划和下方待加入题目。每次自评后，下次复习日期会自动变化。"}</p>
        </div>

        <div className="z-30 -mx-4 flex flex-col gap-3 border-b border-separator bg-background/85 px-4 py-3 backdrop-blur-xl sm:-mx-6 sm:px-6 md:sticky md:top-14 md:flex-row md:items-center md:justify-between">
          <div className="flex flex-wrap items-center gap-3">
            <Segment aria-label={isEn ? "Group by" : "分组方式"} onSelectionChange={(key) => changeReviewGroupBy(key as ReviewGroupBy)} selectedKey={reviewGroupBy}>
              {(isEn
                ? [{ id: "tier", label: "Priority" }, { id: "level", label: "Difficulty" }, { id: "topic", label: "Topic" }]
                : [{ id: "tier", label: "重要程度" }, { id: "level", label: "难度" }, { id: "topic", label: "题型" }]
              ).map((option) => (
                <Segment.Item id={option.id} key={option.id}>{option.label}</Segment.Item>
              ))}
            </Segment>
            <Segment aria-label={isEn ? "Filter by review state" : "复习状态筛选"} onSelectionChange={(key) => changeReviewFilter(key as ReviewStatusFilter)} selectedKey={reviewFilter} size="sm" variant="ghost">
              <Segment.Item id="all">{isEn ? "All" : "全部"}</Segment.Item>
              <Segment.Item id="due">{isEn ? "Due" : "今日到期"}</Segment.Item>
              <Segment.Item id="upcoming">{isEn ? "Upcoming" : "未到期"}</Segment.Item>
            </Segment>
          </div>
          <div className="md:w-64" ref={reviewSearchRef}>
            <SearchField aria-label={isEn ? "Search review problems" : "搜索复习题目"} className="w-full" onChange={setListQuery} value={listQuery}>
              <SearchField.Group>
                <SearchField.SearchIcon />
                <SearchField.Input placeholder={isEn ? "ID, title, or topic (press /)" : "题号、题名或题型（按 / 搜索）"} />
                <SearchField.ClearButton />
              </SearchField.Group>
            </SearchField>
          </div>
        </div>

        {counts.due === 0 && !reviewListIsFiltered && (
          <Card className="relative flex flex-col items-center gap-3 overflow-hidden px-6 py-7 text-center">
            <span className="font-pixel text-[11px] tracking-[0.18em] text-accent">CLEAR FOR TODAY</span>
            <p className="text-base font-medium">{isEn ? "No problems are due today." : "今天没有到期的题目。"}</p>
            <p className="max-w-2xl text-sm leading-6 text-muted">
              {trackedSorted.length === 0 && masteredSorted.length === 0
                ? (isEn ? "Nothing here yet. Add a hot problem below; its first review will be tomorrow. The search and grouping above already work on the available cards below; the due/upcoming filter applies once you have a plan." : "还没有题目。在下面「添加题目」里挑几道热题加进来。学完一题后，在下面把它加入计划；第一次复习安排在明天。上面的搜索和分组现在就能筛选题库；加入后，「今日到期 / 未到期」筛选也会生效。")
                : trackedSorted.length === 0
                  ? (isEn ? "All scheduled problems are mastered." : "计划里的题目都已完成。")
                  : nextDate ? (isEn ? `Next due date: ${nextDate}.` : `下一批复习日期：${nextDate}。计划里的题可以随时提前复习。`) : (isEn ? "All scheduled problems are mastered." : "计划里的题目都已完成。")}
            </p>
          </Card>
        )}

        {trackedSorted.length > 0 && (
          reviewGroups.length === 0 ? (
            <div className="rounded-3xl border border-dashed border-border px-6 py-10 text-center">
              <p className="text-sm font-medium">{isEn ? "No matching problems" : "没有符合条件的题目"}</p>
              <p className="mt-1 text-xs text-muted">{isEn ? "Try another keyword, or switch the review filter back to All." : "换个关键词，或者把复习状态筛选改回「全部」。"}</p>
              <button
                className="mt-3 inline-flex items-center rounded-lg border border-border px-3 py-1.5 text-xs text-muted transition-colors hover:border-accent/40 hover:text-accent"
                onClick={() => { setListQuery(""); changeReviewFilter("all"); }}
                type="button"
              >
                {isEn ? "Clear search & filters" : "清除搜索和筛选"}
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-7">
              {reviewGroups.map((group) => {
                const meta = reviewGroupMeta(reviewGroupBy, group.key, locale);
                return (
                  <div className="flex flex-col gap-3" key={group.key}>
                    <ReviewGroupHeading count={group.items.length} desc={meta.desc} title={meta.title} />
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                      {group.items.map((row) => (
                        <ReviewProblemCard
                          active={activeId === row.item.problemId}
                          isEn={isEn}
                          key={row.item.problemId}
                          locale={locale}
                          onRemove={remove}
                          onReview={startReview}
                          row={row}
                          today={today}
                        />
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )
        )}

        {masteredSorted.length > 0 && (
          <details className="rounded-2xl border border-border bg-surface/50 px-4 py-3">
            <summary className="cursor-pointer select-none text-sm text-muted">
              <span className="font-pixel me-2 text-[10px] tracking-wider text-success">DONE</span>
              {isEn ? "Mastered" : "已掌握"} · {masteredSorted.length} {isEn ? "problems" : "题"}
            </summary>
            <div className="mt-3 grid gap-1">
              {masteredSorted.map(({ item, problem }) => (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-separator pt-2 text-sm first:border-t-0 first:pt-0" key={item.problemId}>
                  <span className="inline-flex flex-wrap items-center gap-2"><span className="font-mono text-[11px] text-success">✓ #{problem.id}</span><ProblemLink problem={problem} locale={locale} /></span>
                  <button className="rounded-lg px-2 py-1 text-xs text-muted hover:bg-danger/10 hover:text-danger" onClick={() => remove(problem.id)} type="button">{isEn ? "Remove" : "移出计划"}</button>
                </div>
              ))}
            </div>
          </details>
        )}
      </section>

      <details
        className="overflow-hidden rounded-3xl border border-border bg-surface/70 shadow-surface"
        id="review-add"
        onToggle={(event) => setAddOpen(event.currentTarget.open)}
        open={addOpen}
      >
        <summary className="flex cursor-pointer list-none flex-wrap items-center gap-3 px-4 py-4 select-none [&::-webkit-details-marker]:hidden sm:px-5">
          <span className="grid size-8 shrink-0 place-items-center rounded-xl border border-accent/30 bg-accent/5 font-pixel text-sm text-accent">+</span>
          <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className="font-pixel text-[11px] tracking-[0.16em] text-accent">ADD TO PLAN</span>
            <span className="text-sm font-medium">{isEn ? "Add problems" : "添加题目到复习计划"}</span>
          </span>
          <span className="font-mono text-xs text-muted">{index ? (listQuery.trim() ? `${isEn ? "Matched" : "匹配"} ${untracked.length} / ${isEn ? "total" : "共"} ${untrackedTotal} ${isEn ? "not in plan" : "道未加入"}` : `${untrackedTotal} ${isEn ? "available" : "道未加入"}`) : "--"}</span>
          <ChevronDown className={clsx("shrink-0 text-muted transition-transform", addOpen && "rotate-180")} height={14} width={14} />
        </summary>
        <div className="border-t border-separator px-4 pb-4 pt-4 sm:px-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <SearchField aria-label={isEn ? "Search problems to add" : "搜索要加入复习的题目"} className="w-full sm:max-w-sm" onChange={setListQuery} value={listQuery}>
              <SearchField.Group>
                <SearchField.SearchIcon />
                <SearchField.Input placeholder={isEn ? "Problem number, name, or topic" : "题号、题名或题型"} />
                <SearchField.ClearButton />
              </SearchField.Group>
            </SearchField>
            <p className="m-0 text-xs leading-5 text-muted sm:text-right">
              {isEn ? "Click a card to add it. First review is tomorrow." : "点题目卡片即可加入；加入后明天首次复习。"}
            </p>
          </div>
          {indexError && !index ? (
            <p className="mt-4 text-sm text-danger">{isEn ? "Could not load the problem index." : "题目索引加载失败。"}</p>
          ) : indexLoading && !index ? (
            <p className="mt-4 text-sm text-muted">{isEn ? "Loading problems..." : "正在加载题目…"}</p>
          ) : (
            <div className="mt-4 pt-1">
              {untrackedGroups.length === 0 ? (
                <div className="px-2 py-4 text-sm text-muted">
                  <p className="m-0">
                    {listQuery.trim()
                      ? (isEn ? "No matching problems left." : "没有符合条件的题目。")
                      : (isEn ? "All problems are already in your review plan." : "所有题目都已加入复习计划。")}
                  </p>
                  {listQuery.trim() && (
                    <button
                      className="mt-2 inline-flex items-center rounded-lg border border-border px-2.5 py-1 text-xs text-muted transition-colors hover:border-accent/40 hover:text-accent"
                      onClick={() => setListQuery("")}
                      type="button"
                    >
                      {isEn ? "Clear search" : "清除搜索"}
                    </button>
                  )}
                </div>
              ) : (
                <div className="flex flex-col gap-6">
                  {untrackedGroups.map((group) => {
                    const meta = reviewGroupMeta(reviewGroupBy, group.key, locale);
                    return (
                      <div className="flex flex-col gap-3" key={group.key}>
                        <ReviewGroupHeading count={group.items.length} desc={meta.desc} title={meta.title} />
                        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                          {group.items.map((problem) => (
                            <div className="h-full rounded-xl" data-review-add-card={problem.id} key={problem.id}>
                              <button
                                aria-label={isEn ? "Add" : "加入"}
                                className="group block h-full w-full rounded-2xl text-left outline-none focus-visible:ring-2 focus-visible:ring-accent"
                                onClick={() => add(problem.id)}
                                type="button"
                              >
                                <span className="card card--default flex h-full min-h-[142px] flex-col gap-3 p-4 transition duration-200 group-hover:-translate-y-0.5 group-hover:border-accent/30 group-hover:shadow-lg">
                                  <span className="flex items-center justify-between">
                                    <span className="font-pixel text-[11px] tracking-wider text-muted">#{problem.id}</span>
                                    <span className="inline-flex items-center gap-1 text-[11px] text-muted transition-colors group-hover:text-accent">
                                      <span aria-hidden className="font-pixel text-[12px]">+</span>{isEn ? "Add" : "加入"}
                                    </span>
                                  </span>
                                  <span className="text-[15px] font-semibold leading-snug transition-colors group-hover:text-accent" data-review-add-title>{problem.name}</span>
                                  <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] leading-4 text-muted" data-review-add-schedule>
                                    <span className="font-pixel text-[10px] tracking-wider text-accent/80">REVIEW</span>
                                    <span>{isEn ? "Starts tomorrow · then 3 → 7 → 15 → 30 days" : "加入后：明天首复 → 3 → 7 → 15 → 30 天"}</span>
                                  </span>
                                  <span className="mt-auto flex flex-wrap items-center gap-2">
                                    <LevelPixels level={problem.level} />
                                    <TopicChip topic={problem.topic} />
                                    <TierChip tier={problem.tier} />
                                    <ChevronRight className="ms-auto text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-accent" height={14} width={14} />
                                  </span>
                                </span>
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </details>
    </div>
  );
}
