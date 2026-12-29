// node lib/review/test/core.test.ts
import assert from "node:assert/strict";

import {
  addDays,
  addReviewItem,
  dateKey,
  dueItems,
  getReviewCounts,
  normalizeReviewState,
  rateReviewItem,
  removeReviewItem,
} from "../../review-core.ts";

const day0 = new Date(2026, 11, 29, 12, 0, 0);
const at = (key: string) => new Date(`${key}T12:00:00`);
const itemOf = (state: ReturnType<typeof addReviewItem>, id = 3) => state.items[String(id)];

let state = addReviewItem(normalizeReviewState(null), 3, day0);
assert.equal(itemOf(state).level, 0, "加入后从第 1 天档开始");
assert.equal(itemOf(state).dueAt, "2026-12-30", "加入后明天首次复习");
assert.equal(getReviewCounts(state, dateKey(day0)).due, 0);
assert.equal(getReviewCounts(state, "2026-12-30").due, 1);
assert.equal(dueItems(state, "2026-12-30")[0].problemId, 3);

state = rateReviewItem(state, 3, "good", at("2026-12-30"));
assert.equal(itemOf(state).level, 1, "熟练升到第 3 天档");
assert.equal(itemOf(state).dueAt, addDays("2026-12-30", 3));
assert.equal(itemOf(state).reviews, 1);
assert.equal(itemOf(state).goodStreak, 1);
assert.equal(getReviewCounts(state, "2026-12-30").reviewedToday, 1);

state = rateReviewItem(state, 3, "hard", at("2027-01-02"));
assert.equal(itemOf(state).level, 1, "生疏不升档");
assert.equal(itemOf(state).dueAt, addDays("2027-01-02", 2), "第 3 天档生疏时缩短到 2 天后");
assert.equal(itemOf(state).goodStreak, 0);

state = rateReviewItem(state, 3, "good", at("2027-01-04"));
assert.equal(itemOf(state).level, 2);
assert.equal(itemOf(state).dueAt, addDays("2027-01-04", 7));

state = rateReviewItem(state, 3, "hint", at("2027-01-11"));
assert.equal(itemOf(state).level, 1, "需要提示降一档");
assert.equal(itemOf(state).dueAt, "2027-01-12", "需要提示时次日复习");

state = rateReviewItem(state, 3, "again", at("2027-01-12"));
assert.equal(itemOf(state).level, 0, "完全不会回到第 1 天档");
assert.equal(itemOf(state).dueAt, "2027-01-13");
assert.equal(itemOf(state).lapses, 1);

for (let i = 0; i < 4; i++) {
  const due = itemOf(state).dueAt!;
  state = rateReviewItem(state, 3, "good", at(due));
  assert.equal(itemOf(state).level, i + 1);
}
assert.equal(itemOf(state).level, 4, "连续熟练后到达第 30 天档");
state = rateReviewItem(state, 3, "good", at(itemOf(state).dueAt!));
assert.equal(itemOf(state).mastered, true, "走完 30 天档后标记已掌握");
assert.equal(itemOf(state).dueAt, null);

assert.equal(getReviewCounts(state, "2027-03-01").mastered, 1);
assert.equal(dueItems(state, "2027-03-01").length, 0);
assert.equal(removeReviewItem(state, 3).items["3"], undefined);

const recovered = normalizeReviewState({
  version: 1,
  updatedAt: "2026-12-29T00:00:00.000Z",
  items: { "3": { problemId: 3, level: 999, dueAt: "bad", mastered: false } },
});
assert.equal(recovered.items["3"].level, 4, "坏档位被夹到合法范围");
assert.equal(recovered.updatedAt, "2026-12-29T00:00:00.000Z");

console.log("ok - ebbinghaus review core (add / good / hard / hint / again / master / normalize)");
