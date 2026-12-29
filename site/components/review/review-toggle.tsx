"use client";

import { Button } from "@heroui/react";
import NextLink from "next/link";

import { localePath, useLocale } from "@/lib/i18n";
import { useReview } from "@/lib/review";
import { isDue } from "@/lib/review-core";

/** 题目页的「加入复习 / 今日复习」小按钮；加入后第一遍复习排在明天。 */
export function ReviewToggle({ problemId }: { problemId: number }) {
  const locale = useLocale();
  const isEn = locale === "en";
  const { ready, itemOf, add, today, counts } = useReview();
  if (!ready) return null;
  const item = itemOf(problemId);

  if (!item) {
    return (
      <Button
        aria-label={isEn ? "Add this problem to spaced review" : "把这道题加入艾宾浩斯复习计划"}
        onPress={() => add(problemId)}
        size="sm"
        variant="secondary"
      >
        {isEn ? "Add to review" : "加入复习"}
      </Button>
    );
  }

  const due = isDue(item, today);
  return (
    <NextLink
      aria-label={isEn ? "Open spaced review" : "打开艾宾浩斯复习"}
      className="inline-flex no-underline"
      href={localePath("/review/", locale)}
      prefetch={false}
      title={item.mastered
        ? (isEn ? "Mastered — open review plan" : "已掌握，打开复习计划")
        : due
          ? (isEn ? "Due today — open review" : "今天到期，去复习")
          : isEn ? `In review plan — next: ${item.dueAt}` : `在复习计划中，下次：${item.dueAt}`}
    >
      <Button
        aria-label={isEn ? "Review status" : "复习状态"}
        size="sm"
        variant={due ? "primary" : "secondary"}
      >
        <span className={`size-1.5 rounded-full ${due ? "bg-white" : item.mastered ? "bg-success" : "bg-accent"}`} />
        {due ? (isEn ? "Review today" : "今日复习") : item.mastered ? (isEn ? "Mastered" : "已掌握") : (isEn ? "In review" : "复习中")}
        {due && counts.due > 0 ? <span className="font-mono text-[10px] opacity-75">· {counts.due}</span> : null}
      </Button>
    </NextLink>
  );
}
