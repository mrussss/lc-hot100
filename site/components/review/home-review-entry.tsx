"use client";

import { Card } from "@heroui/react";
import NextLink from "next/link";

import { localePath, useLocale } from "@/lib/i18n";
import { useReview } from "@/lib/review";

function MiniCurve() {
  return (
    <svg aria-hidden className="h-auto w-full overflow-visible" viewBox="0 0 110 48">
      <path d="M2 7 C 12 26, 18 33, 24 34 L 24 7 C 35 23, 40 28, 46 29 L 46 7 C 57 20, 64 24, 72 25 L 72 7 C 85 16, 92 18, 100 19 L 100 7" fill="none" stroke="var(--accent)" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" />
      {[24, 46, 72, 100].map((x, index) => <circle cx={x} cy={[34, 29, 25, 19][index]} fill="var(--accent)" key={x} r="2" />)}
    </svg>
  );
}

export function ReviewHomeEntry() {
  const locale = useLocale();
  const isEn = locale === "en";
  const { ready, counts } = useReview();
  const summary = !ready
    ? (isEn ? "Loading review plan…" : "正在读取复习计划…")
    : counts.tracked === 0
      ? (isEn ? "No review plan yet — add a problem after studying it." : "还没有复习计划；学完一题，把它加进记忆曲线。")
      : counts.due > 0
        ? (isEn ? `${counts.due} due now — recall first, then reveal.` : `今天到期 ${counts.due} 道，先回忆再看答案。`)
        : (isEn ? "Today's queue is clear." : "今天的到期队列已清空；没到期的也可以提前复习。");

  return (
    <NextLink className="group block rounded-3xl no-underline outline-none focus-visible:ring-2 focus-visible:ring-accent" href={localePath("/review/", locale)} prefetch={false}>
      <Card className="relative flex-row flex-wrap items-stretch gap-0 overflow-hidden p-0 transition duration-200 group-hover:-translate-y-0.5 group-hover:shadow-lg">
        <div className="flex min-w-0 flex-1 items-center gap-4 px-4 py-4 sm:px-5">
          <div className="hidden w-24 shrink-0 sm:block"><MiniCurve /></div>
          <div className="flex min-w-0 flex-col gap-1.5">
            <span className="font-pixel text-[10px] tracking-[0.18em] text-accent">EBBINGHAUS · REVIEW</span>
            <span className="text-[15px] font-semibold leading-snug">{isEn ? "Memory curve review" : "艾宾浩斯记忆曲线"}</span>
            <span className="text-xs leading-5 text-muted">{summary}</span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-3 border-t border-separator px-4 py-3 sm:border-s sm:border-t-0 sm:px-5">
          <div className="flex min-w-14 flex-col gap-0.5">
            <span className="font-pixel text-[9px] tracking-wider text-muted">{isEn ? "DUE" : "今日到期"}</span>
            <span className="text-2xl font-semibold leading-none tabular-nums">{ready ? counts.due : "--"}</span>
          </div>
          <span className="inline-flex items-center gap-1 rounded-lg bg-accent/10 px-2.5 py-1.5 text-xs font-medium text-accent transition-colors group-hover:bg-accent/15">
            {isEn ? "Open review →" : "打开复习 →"}
          </span>
        </div>
      </Card>
    </NextLink>
  );
}
