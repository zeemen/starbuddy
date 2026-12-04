// 作答原文的显示（specs/review-answer-view 第三节第 5 条）：纯文本，保留换行，不渲染 HTML / Markdown——
// 文字一律作为 React 文本节点输出（自动转义），不注入 HTML。学生身份不在这里出现（后端不给）。
import { ANSWER_KIND_LABEL, formatTime, type TaskAnswer } from '../../../../lib/review.ts';

export function AnswerText({ answer }: { answer: TaskAnswer }) {
  return (
    <div data-testid="answer" data-kind={answer.kind}>
      <p className="muted">
        题目 <code>{answer.item_id}</code> · {ANSWER_KIND_LABEL[answer.kind] ?? answer.kind} · 作答时间 {formatTime(answer.answered_at)}
      </p>
      {answer.kind === 'response_choice' ? (
        <p data-testid="answer-choice">选了：{answer.choice && answer.choice.length ? answer.choice.join('、') : '（没有选）'}</p>
      ) : (
        <pre className="answer-text" data-testid="answer-text">{answer.text ?? ''}</pre>
      )}
    </div>
  );
}
