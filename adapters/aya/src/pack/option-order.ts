// 打乱选项顺序（specs/aya-item-stems）：旧题库 369 道单选里 349 道的正确答案是 A，照原样出题一眼就能看出规律。
// 只在生成内容包时做一次：每道题按题号算出固定的新顺序，重新标 A、B、C……，标准答案、选项的陷阱码、提示里提到的选项字母一起换。
// 运行时不再打乱，判分、诊断、提示、讲题对话看到的是同一套字母。
import { createHash } from "node:crypto";

/**
 * 题面里的 A、B 是点名、方案名、组名或商品名的题：提示里只有单独成句的“选 X。”是选项字母，其余不动。
 * 其他选择题的提示里，公式外单独出现的 A–D 一律是选项字母。旧题库换了版本要重看这张表（tests/item-stems.test.ts 核对换完后的一致）。
 */
export const NAMED_LETTER_ITEMS: ReadonlySet<string> = new Set([
  "Q-APP-U01-D-003", "Q-APP-U02-D-001", "Q-INEQ-U05-R-001", "Q-LEQ-U06-D-001", "Q-SLE-U05-D-006",
  "Q-PLN-U01-D-003", "Q-PLN-U01-D-004", "Q-PLN-U02-D-002", "Q-PLN-U02-D-003", "Q-PLN-U02-T-001",
  "Q-TRF-U01-D-002", "Q-TRF-U01-T-001", "Q-TRF-U02-D-004", "Q-TRF-U03-D-002", "Q-TRF-U03-T-001",
]);

/** 旧字母 → 新字母。顺序只取决于题号（sha256），两次生成相同 */
export function optionKeyMap(id: string, keys: readonly string[]): Map<string, string> {
  const rank = (k: string) => createHash("sha256").update(`aya-option-order/1\0${id}\0${k}`).digest("hex");
  const shuffled = [...keys].sort((a, b) => (rank(a) < rank(b) ? -1 : 1));
  const sorted = [...keys].sort();
  return new Map(shuffled.map((old, i) => [old, sorted[i]!]));
}

const LETTER = /(?<![A-Za-z∠'])[A-D](?![A-Za-z'])/g;
const CHOSEN = /(?<=(?<!可)选\s*)[A-D](?=。)/g;
const LETTER_LIST = /[A-D](?:、[A-D])+/g;

/** 提示原文里的选项字母换成新字母（公式里的字母不动；“A、B、D”这样的并列换完后按字母排好） */
export function relabelHint(id: string, hint: string, map: ReadonlyMap<string, string>): string {
  const named = NAMED_LETTER_ITEMS.has(id);
  return hint.split("$").map((part, i) => {
    if (i % 2 === 1) return part;
    const swapped = part.replace(named ? CHOSEN : LETTER, (k) => map.get(k) ?? k);
    return named ? swapped : swapped.replace(LETTER_LIST, (l) => l.split("、").sort().join("、"));
  }).join("$");
}
