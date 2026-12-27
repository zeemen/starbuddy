// 题面答案词扫描的人工核对名单（specs/aya-item-stems）：这些填空题的标准答案恰好就是题干给出的已知量、待选的式子或备选词，
// 不是把答案写漏了出来。名单以外的题，题面出现标准答案照旧拒绝生成、拒绝启动。
export const ANSWER_IS_A_GIVEN: ReadonlySet<string> = new Set([
  // 备选的式子或词就列在题干里
  "Q-ALG-U04-R-001", "Q-LEQ-U01-R-001", "Q-PRC-U01-T-001", "Q-PRC-U01-R-001", "Q-PRC-U02-D-003", "Q-PRC-U02-R-001", "Q-PRF-U02-T-001",
  // 性质题：答案与已知的长度或角度相等
  "Q-PLN-U06-D-001", "Q-PLN-U06-D-004", "Q-PLN-U06-R-002", "Q-TRF-U01-D-003", "Q-TRF-U01-D-004", "Q-TRF-U01-R-001",
  "Q-TRF-U02-D-005", "Q-TRF-U03-D-005", "Q-AXS-U03-R-001", "Q-DCE-U01-D-004",
  // 对应边的字母出现在三角形名字里；增长率 10 出现在 100 里
  "Q-CGT-U01-D-003", "Q-EQU-U10-L-002",
]);
