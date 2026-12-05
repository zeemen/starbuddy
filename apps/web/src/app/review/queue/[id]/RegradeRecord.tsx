// 已结案判分任务的改判记录（specs/review-regrade PR 3）：只显示结构化字段，不显示改判人账号与学生身份（后端不给）。
import { VERDICT_LABEL, formatTime, type RegradeReason, type TaskRegrade } from '../../../../lib/review.ts';

const reasonName = (reasons: RegradeReason[] | null, code: string): string => reasons?.find((r) => r.code === code)?.label ?? code;

/** 已结案判分任务的改判记录：只有结构化字段（结论、总分、原因码、时间、是否本人、改判后的判分是否已写出） */
export function RegradeRecord({ r, reasons }: { r: TaskRegrade; reasons: RegradeReason[] | null }) {
  return (
    <p data-testid="regrade-record" data-applied={String(r.applied)}>
      改判为：{VERDICT_LABEL[r.verdict] ?? r.verdict} · 总分 {r.score_total} / {r.max_total} · 原因 {reasonName(reasons, r.reason_code)}
      （<code>{r.reason_code}</code>）· {formatTime(r.created_at)} · {r.by_me ? '由我改判' : '由他人改判'} ·
      {r.applied ? ' 改判后的判分已写出' : ' 改判后的判分待学习服务写出'}
    </p>
  );
}
