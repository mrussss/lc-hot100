"use client";

import { Button, Card, SearchField } from "@heroui/react";
import clsx from "clsx";
import NextLink from "next/link";
import { useEffect, useMemo, useState } from "react";

import { ChevronDown, ChevronRight, DocIcon, EyeIcon, PlayIcon, ExternalIcon } from "@/components/icons";
import { LevelPixels, PixelTitle } from "@/components/pixel";
import { LevelChip, TierChip, TopicChip } from "@/components/tags";
import { KPIGroup } from "@/components/ui";
import { ForgettingCurve } from "@/components/review/forgetting-curve";
import { useLocale, localePath, apiPath } from "@/lib/i18n";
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
import type { IndexData, ProblemDetail, ProblemSummary } from "@/lib/types";
import { byImportance } from "@/lib/types";
import { useApi } from "@/lib/use-api";

const RATING_TONE: Record<ReviewRating, { border: string; dot: string; text: string }> = {
  again: { border: "border-danger/30 hover:border-danger hover:bg-danger/5", dot: "bg-danger", text: "text-danger" },
  hint: { border: "border-warning/35 hover:border-warning hover:bg-warning/5", dot: "bg-warning", text: "text-warning" },
  hard: { border: "border-accent/30 hover:border-accent hover:bg-accent/5", dot: "bg-accent", text: "text-accent" },
  good: { border: "border-success/35 hover:border-success hover:bg-success/5", dot: "bg-success", text: "text-success" },
};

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

function ProblemLink({ problem, locale, children }: { problem: ProblemSummary; locale: "zh" | "en"; children?: React.ReactNode }) {
  return (
    <NextLink
      className="text-foreground no-underline transition-colors hover:text-accent"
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
          <span>{REVIEW_STAGE_LABELS[item.level]}</span>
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
                {REVIEW_STAGE_LABELS[item.level]}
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

export function ReviewBoard() {
  const locale = useLocale();
  const isEn = locale === "en";
  const { ready, state, today, counts, bridge, sync, add, remove, rate } = useReview();
  const { data: index, error: indexError, loading: indexLoading } = useApi<IndexData>(apiPath("/api/problems", locale));
  const [activeId, setActiveId] = useState<number | null>(null);
  const [completed, setCompleted] = useState<{ id: number; rating: ReviewRating; item: ReviewItem } | null>(null);
  const [query, setQuery] = useState("");
  const [addOpen, setAddOpen] = useState(false);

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
  const untracked = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (index?.problems ?? [])
      .filter((problem) => !state.items[String(problem.id)])
      .filter((problem) => !q || `${problem.id} ${problem.name} ${problem.topic}`.toLowerCase().includes(q))
      .sort(byImportance);
  }, [index, state.items, query]);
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

      {activeRow?.item && activeRow.problem ? (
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
      ) : counts.due > 0 ? (
        <section className="flex flex-col gap-3">
          <ReviewHeading index="01 / QUEUE" meta={`${counts.due} ${isEn ? "due" : "道到期"}`} title={isEn ? "Due today" : "今日到期"} />
          <p className="text-xs text-muted">{isEn ? "Oldest due first. Start from the top." : "按到期先后排列；先做最上面的一道。完成后按真实情况自评。"}</p>
          <Card className="gap-0 overflow-hidden p-0">
            <div className="divide-y divide-separator">
              {dueSorted.map(({ item, problem }, index) => (
                <div className="flex flex-wrap items-center gap-3 px-4 py-3 transition-colors hover:bg-surface-secondary/40 sm:px-5" key={item.problemId}>
                  <span className="w-6 shrink-0 font-pixel text-[10px] text-muted">{String(index + 1).padStart(2, "0")}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-[15px] font-semibold"><ProblemLink problem={problem} locale={locale}>{problem.id}. {problem.name}</ProblemLink></span>
                      <TierChip tier={problem.tier} />
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted">
                      <LevelChip level={problem.level} />
                      <TopicChip topic={problem.topic} />
                      <span className="inline-flex items-center gap-2"><StageDots item={item} />{REVIEW_STAGE_LABELS[item.level]}</span>
                      <span className="text-danger">{dueText(item, today, isEn)}</span>
                    </div>
                  </div>
                  <Button onPress={() => startReview(item.problemId)} size="sm" variant="primary">{isEn ? "Start review" : "开始复习"}</Button>
                </div>
              ))}
            </div>
          </Card>
        </section>
      ) : (
        <section className="flex flex-col gap-3">
          <ReviewHeading index="01 / QUEUE" title={isEn ? "Due today" : "今日到期"} />
          <Card className="relative flex flex-col items-center gap-3 overflow-hidden px-6 py-9 text-center">
            <span className="font-pixel text-[11px] tracking-[0.18em] text-accent">CLEAR FOR TODAY</span>
            <p className="text-base font-medium">{isEn ? "No problems are due today." : "今天没有到期的题目。"}</p>
            <p className="max-w-xl text-sm leading-6 text-muted">
              {counts.tracked === 0
                ? (isEn ? "Add a problem below after studying it. Its first review will be tomorrow." : "学完一题后，在下面把它加入计划；第一次复习安排在明天。想马上试一遍，可以用下面的「提前复习」。")
                : nextDate ? (isEn ? `Next due date: ${nextDate}.` : `下一批复习日期：${nextDate}。计划里的题可以随时提前复习。`) : (isEn ? "All scheduled problems are mastered." : "计划里的题目都已完成。")}
            </p>
          </Card>
        </section>
      )}

      <section className="flex flex-col gap-3">
        <ReviewHeading index="02 / PLAN" meta={`${counts.tracked} ${isEn ? "tracked" : "道在计划中"}`} title={isEn ? "My review plan" : "我的复习计划"} />
        <p className="text-xs text-muted">{isEn ? "Problems you have added. Ratings adjust their next date. You can review any of them early." : "已经加入的题目；每次自评后，下次日期会自动变化。到期的先复习，没到期的也可以提前复习。"}</p>
        {trackedSorted.length === 0 && masteredSorted.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border px-5 py-5 text-sm text-muted">
            {isEn ? "Nothing here yet. Use the add panel below." : "还没有题目。在下面「添加题目」里挑几道热题加进来。"}
          </div>
        ) : (
          trackedSorted.length > 0 && (
            <Card className="gap-0 overflow-hidden p-0">
              <div className="divide-y divide-separator">
                {trackedSorted.map(({ item, problem }) => {
                  const due = isDue(item, today);
                  return (
                    <div className="flex flex-wrap items-center gap-3 px-4 py-3 transition-colors hover:bg-surface-secondary/40 sm:px-5" key={item.problemId}>
                      <span className="w-8 shrink-0 font-mono text-[11px] text-muted">#{problem.id}</span>
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                        <ProblemLink problem={problem} locale={locale}>{problem.name}</ProblemLink>
                        <TierChip tier={problem.tier} />
                      </div>
                      <span className="inline-flex items-center gap-2 text-xs text-muted"><StageDots item={item} />{REVIEW_STAGE_LABELS[item.level]}</span>
                      <span className={`flex w-24 shrink-0 flex-col items-end leading-tight ${due ? "text-danger" : "text-muted"}`}>
                        <span className="text-[10px] tracking-wide text-muted">{isEn ? "NEXT REVIEW" : "下次复习"}</span>
                        <span className="mt-0.5 text-xs">{dueText(item, today, isEn)}</span>
                      </span>
                      <div className="flex items-center gap-1">
                        <Button onPress={() => startReview(item.problemId)} size="sm" variant={due ? "primary" : "secondary"}>{due ? (isEn ? "Review" : "复习") : (isEn ? "Review early" : "提前复习")}</Button>
                        <NextLink className="inline-flex h-8 items-center rounded-lg px-2 text-xs text-muted no-underline hover:bg-surface-secondary hover:text-foreground" href={localePath(`/p/${problem.id}/`, locale)} prefetch={false}>{isEn ? "Open" : "去题目页"}</NextLink>
                        <button className="inline-flex h-8 items-center rounded-lg px-2 text-xs text-muted transition-colors hover:bg-danger/10 hover:text-danger" onClick={() => remove(problem.id)} type="button">{isEn ? "Remove" : "移出"}</button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </Card>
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
          <span className="font-mono text-xs text-muted">{index ? (query.trim() ? `${isEn ? "Matched" : "匹配"} ${untracked.length} / ${isEn ? "total" : "共"} ${untrackedTotal} ${isEn ? "not in plan" : "道未加入"}` : `${untrackedTotal} ${isEn ? "available" : "道未加入"}`) : "--"}</span>
          <ChevronDown className={clsx("shrink-0 text-muted transition-transform", addOpen && "rotate-180")} height={14} width={14} />
        </summary>
        <div className="border-t border-separator px-4 pb-4 pt-4 sm:px-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <SearchField aria-label={isEn ? "Search problems to add" : "搜索要加入复习的题目"} className="w-full sm:max-w-sm" onChange={setQuery} value={query}>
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
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {untracked.map((problem) => (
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
                {!untracked.length && <p className="col-span-full px-2 py-4 text-sm text-muted">{isEn ? "No matching problems left." : "没有符合条件的题目。"}</p>}
              </div>
            </div>
          )}
        </div>
      </details>
    </div>
  );
}
