'use client';
// 点点按钮式问答（specs/t5-tutoring 第四节；点点规格书 4.15 第 7 条）：两个按钮，不打字、不调模型。
//   - 今天先做什么：server action 回渲染好的回答（src/entry/TodayAnswer.tsx）；
//   - 平台怎么用：固定问答，点一个问题展开一条回答（同一时间只展开一条）。
// 不记问过什么：只在组件内存里，不写浏览器存储、不发事件。文案全部在 src/shell/copy.ts。
import { useState, type ReactNode } from 'react';
import { DIANDIAN_FAQ, DIANDIAN_QA as C, TODAY_ORCH, type FaqId } from '../shell/copy.ts';
import { ProcessStatus } from '../shell/ProcessStatus.tsx';
import { todayAnswerAction } from './qa-actions.tsx';

export function QaPanel({ csrf, student, faqs }: { csrf: string; student: string; faqs: readonly FaqId[] }) {
  const [view, setView] = useState<'none' | 'today' | 'howto'>('none');
  const [loading, setLoading] = useState(false);
  const [answer, setAnswer] = useState<ReactNode>(null);
  const [open, setOpen] = useState<FaqId | null>(null);

  const askToday = async () => {
    setView('today');
    setAnswer(null);
    setLoading(true);
    try {
      setAnswer(await todayAnswerAction(csrf, student));
    } catch {
      setAnswer(<p data-testid="diandian-qa-unavailable">{TODAY_ORCH.unavailable}</p>);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="diandian-qa" data-testid="diandian-qa" role="group" aria-label={C.label}>
      <div className="diandian-qa-buttons">
        <button type="button" data-testid="diandian-qa-today" disabled={loading} onClick={askToday}>{C.today}</button>
        <button type="button" data-testid="diandian-qa-howto" aria-expanded={view === 'howto'}
          onClick={() => setView(view === 'howto' ? 'none' : 'howto')}>{C.howto}</button>
      </div>
      <div role="status" data-testid="diandian-qa-answer">
        {view === 'today' ? (loading ? <ProcessStatus stage="preparing" /> : answer) : null}
      </div>
      {view === 'howto' ? (
        <ul className="diandian-qa-list" data-testid="diandian-qa-list">
          {DIANDIAN_FAQ.filter((f) => faqs.includes(f.id)).map((f) => (
            <li key={f.id} data-faq={f.id}>
              <button type="button" aria-expanded={open === f.id} onClick={() => setOpen(open === f.id ? null : f.id)}>{f.q}</button>
              {open === f.id ? <p>{f.a}</p> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
