import type { Metadata } from "next";

import { ReviewBoard } from "@/components/review/review-board";

export const metadata: Metadata = {
  title: "艾宾浩斯复习",
  description: "按 1 → 3 → 7 → 15 → 30 天的艾宾浩斯间隔复习 Hot 100，先回忆，再自评。",
};

export default function ReviewPage() {
  return <ReviewBoard />;
}
