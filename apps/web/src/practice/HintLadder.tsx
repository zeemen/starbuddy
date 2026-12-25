'use client';
// 再练提示（specs/t5-tutoring 第二节）：学生点一次给下一级，提交前最多到第 3 级。
//   - 原文来自内容包，经 BFF 原样转来，这里只把 $…$ 之间按公式排版；放在 data-item-text 里（同题面）；
//   - 看到第几级由学习服务记录，作答时不由前端报；重新打开这道题从第 0 级重看，不会多记；
//   - 票据已用、过期、条目关闭、宵禁交给外层按作答的同一套提示处理；其余失败只在这里说“拿不到”，不影响作答。
import { useId, useState } from 'react';
import { PRACTICE as C } from '../shell/copy.ts';
import { RichRuns } from '../shell/RichItem.tsx';
import { hintPracticeAction } from './actions.ts';
import { stopsItem, type HintView, type UiError } from './view.ts';

export function HintLadder({ csrf, student, subject, ticket, disabled, onStop, onEnd }: {
  csrf: string; student: string; subject: string; ticket: string; disabled: boolean; onStop: (e: UiError) => void;
  /** 这道题没有下一级提示了：讲题对话从这时起才开放 */
  onEnd: () => void;
}) {
  const heading = useId();
  const [seen, setSeen] = useState<HintView[]>([]);
  const [asking, setAsking] = useState(false);
  const [failed, setFailed] = useState(false);
  const last = seen.at(-1);
  const level = last ? last.next : 0;
  const given = seen.filter((h) => h.runs !== null);

  const ask = async () => {
    if (level === null || asking || disabled) return;
    setAsking(true);
    setFailed(false);
    try {
      const r = await hintPracticeAction(csrf, student, subject, ticket, level);
      if (r.kind === 'hint') {
        setSeen((s) => [...s, r.hint]);
        if (r.hint.next === null) onEnd();
      }
      else if (stopsItem(r.error)) onStop(r.error);
      else setFailed(true);
    } finally {
      setAsking(false);
    }
  };

  const note = failed ? C.hintFailed : last?.status === 'none' || (last && last.next === null) ? C.hintEnd : last?.status === 'withheld' ? C.hintWithheld : '';
  return (
    <section className="practice-hints" data-testid="practice-hints" aria-labelledby={given.length > 0 ? heading : undefined}>
      {given.length > 0 ? <h3 id={heading}>{C.hintHeading}</h3> : null}
      <ol aria-live="polite" data-testid="practice-hint-list">
        {given.map((h) => <li key={h.level} data-item-text="hint"><RichRuns runs={h.runs!} /></li>)}
      </ol>
      <p role="status" data-testid="practice-hint-note">{note}</p>
      {level !== null ? (
        <p><button type="button" onClick={() => void ask()} disabled={asking || disabled} data-testid="practice-hint">{last ? C.hintMore : C.hint}</button></p>
      ) : null}
    </section>
  );
}
