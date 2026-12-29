// 练习区的“模式 + 语言”上次选择。和顶栏的常用语言（题解显示偏好）分开存。
// 本地版额外同步：把某门语言设为顶栏默认时，也更新这里的编辑器语言。
import { PRACTICE_LANGUAGES, type PracticeLanguage, type PracticeMode } from "@/lib/practice/types";

export const PRACTICE_OPTIONS_KEY = "hot100:practice:options";
export const PRACTICE_DEFAULT_LANGUAGE_EVENT = "hot100:practice-default-language";

export interface PracticeOptions {
  mode?: PracticeMode;
  language?: PracticeLanguage;
}

export function isPracticeLanguage(value: unknown): value is PracticeLanguage {
  return (PRACTICE_LANGUAGES as string[]).includes(String(value));
}

export function readPracticeOptions(): PracticeOptions {
  try {
    const saved = JSON.parse(localStorage.getItem(PRACTICE_OPTIONS_KEY) || "null") as { mode?: unknown; language?: unknown } | null;
    return {
      mode: saved?.mode === "leetcode" || saved?.mode === "acm" ? saved.mode : undefined,
      language: isPracticeLanguage(saved?.language) ? saved.language : undefined,
    };
  } catch {
    return {};
  }
}

export function writePracticeOptions(next: PracticeOptions) {
  try {
    localStorage.setItem(PRACTICE_OPTIONS_KEY, JSON.stringify(next));
  } catch {
    /* 本次选择仍然有效 */
  }
}

/**
 * 顶栏把某门语言设为默认时调用：
 * - 覆盖旧编辑器语言（旧版本经常留下 language=python，导致默认 C++ 不生效）；
 * - 同一页面里已打开的 PracticeProvider 通过事件立即收到。
 */
export function setPracticeDefaultLanguage(language: PracticeLanguage) {
  const previous = readPracticeOptions();
  writePracticeOptions({ ...previous, language });
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(PRACTICE_DEFAULT_LANGUAGE_EVENT, { detail: language }));
  }
}
