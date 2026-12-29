import type { Metadata } from "next";

import { ReviewBoard } from "@/components/review/review-board";

export const metadata: Metadata = {
  title: "Spaced Review",
  description: "Review Hot 100 with an Ebbinghaus 1 → 3 → 7 → 15 → 30 day ladder. Recall first, then rate yourself.",
};

export default function ReviewPage() {
  return <ReviewBoard />;
}
