'use client';
// 错题再练的作答组件（specs/practice-loop-stage1 PR 4）：取一道题 → 作答 → 显示判分结论、条目新状态与刚做的那道题（只读）。
//   - 数据全部经 server action（服务端 → BFF）；组件不直连 BFF，不知道题目引用、节点答案与错因；
//   - 票据是 BFF 封装的不透明串，只放在组件内存里（不进 DOM、不进地址栏、不写浏览器存储），作答时原样带回；
//     结果未知（retry）或被限流（rate_limited）时用同一张票据、原样的首次作答快照再提交一次（BFF 不再计次；作答控件禁用，
//     避免改了作答之后同一张票据被判“已用”）；票据已用或过期时换一道题；
//   - 结果只显示判分结论（验证器或 Rubric，规则 3）与条目新状态；待复核时只显示“等待复核”；不显示掌握、错因与任何评价；
//   - 题面与作答控件的写法同诊断组件（src/diagnosis/Diagnosis.tsx）：原生表单控件，选项用 fieldset + legend，输入框有 label，
//     状态提示走 role="status"，键盘可操作。
// 文案全部在 src/shell/copy.ts（过禁语与禁用推断词表检查）。
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { Answer } from '../lib/diagnosis.ts';
import { LESSON, PRACTICE as C, PRACTICE_AFTER, PRACTICE_ERROR, PRACTICE_PENDING_REVIEW_WAIT, PRACTICE_VERDICT } from '../shell/copy.ts';
import { RichRuns } from '../shell/RichItem.tsx';
import { MAX_TEXT_ANSWER } from '../diagnosis/limits.ts';
import { ProcessStatus } from '../shell/ProcessStatus.tsx';
import { AnsweredItem, ItemStem } from './AnsweredItem.tsx';
import { SelfReportField } from './SelfReport.tsx';
import { TextAnswer } from './TextAnswer.tsx';
import { HintLadder } from './HintLadder.tsx';
import { TutorChat } from './TutorChat.tsx';
import { answerPracticeAction, followingPracticeAction, nextPracticeAction, type FollowingOutcome } from './actions.ts';
import { cooldownMs } from '../lib/retry-after.ts';
import { useCooldown } from './use-cooldown.ts';
import { keepsTicket, needsNewItem, resubmitsSnapshot, shanghaiMinute, type AnswerView, type ReadyView, type SelfReport, type UiError } from './view.ts';

type Phase = 'loading' | 'item' | 'result' | 'empty' | 'stopped';

export function PracticeItem({ csrf, student, subject, entry, listHref, lessonHref = null }: {
  csrf: string; student: string; subject: string; entry: string; listHref: string;
  /** 原题的讲评课页面地址（讲评课开关开着、原题有讲评课时才有）；只在判分结果之后显示 */
  lessonHref?: string | null;
}) {
  const ids = { heading: useId(), answer: useId(), count: useId() };
  const [phase, setPhase] = useState<Phase>('loading');
  const [ready, setReady] = useState<ReadyView | null>(null);
  const [result, setResult] = useState<AnswerView | null>(null);
  /** 判了分的那份作答：留在结果页上给学生对照（specs/practice-keep-item） */
  const [answered, setAnswered] = useState<Answer | null>(null);
  const [error, setError] = useState<UiError | null>(null);
  const [busy, setBusy] = useState(false);
  // 作答被闸门拒或被限流后，提交按钮按 retry-after 冷却（specs/retry-after-cooldown）；冷却结束只恢复按钮，不自动重发
  const { cooling, start: startCooldown, clear: clearCooldown } = useCooldown();
  const [text, setText] = useState('');
  const [choice, setChoice] = useState<string[]>([]);
  /** 学生自己选的把握度（可以不选）；和作答一起记进首次提交的快照，再提交时原样发 */
  const [sure, setSure] = useState<SelfReport | null>(null);
  const [message, setMessage] = useState('');
  const [hintsDone, setHintsDone] = useState(false);
  /** 判分之后还有没有别的条目可练；没问到时为 null，页面不提（返回列表照常在） */
  const [following, setFollowing] = useState<FollowingOutcome | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const started = useRef(false);
  /** 这张票据首次提交时的作答快照（只在组件内存）；结果未知或限流后再提交时原样发它 */
  const sent = useRef<Answer | null>(null);

  const load = useCallback(async () => {
    setPhase('loading');
    sent.current = null;
    setError(null); setMessage(''); setResult(null); setAnswered(null); setReady(null); setHintsDone(false); setSure(null); setText(''); setChoice([]);
    clearCooldown();
    const r = await nextPracticeAction(csrf, student, subject, entry);
    if (r.kind === 'ready') {
      setReady(r.ready);
      setPhase('item');
    } else if (r.kind === 'empty') {
      setPhase('empty');
    } else {
      setError(r.error);
      setPhase('stopped');
    }
  }, [csrf, student, subject, entry, clearCooldown]);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void load();
  }, [load]);

  useEffect(() => {
    if (phase !== 'loading') heading.current?.focus();
  }, [phase, ready?.ticket]);

  useEffect(() => {
    if (phase !== 'result') return;
    let stale = false;
    followingPracticeAction(csrf, student, subject, entry).then((r) => { if (!stale) setFollowing(r); }, () => { /* 没问到：不提 */ });
    return () => { stale = true; setFollowing(null); };
  }, [phase, csrf, student, subject, entry]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready || busy || cooling) return;
    const answer: Answer | null = sent.current
      ?? (ready.item.format === 'fill' || ready.item.format === 'text' ? (text.trim() ? { text: text.trim() } : null)
        : (choice.length ? { choice: [...choice] } : null));
    if (!answer) return setMessage(C.needAnswer);
    sent.current = answer;
    setBusy(true);
    setError(null);
    try {
      const r = await answerPracticeAction(csrf, student, subject, entry, ready.ticket, answer, ready.item.format === 'text' ? null : sure);
      if (r.kind === 'result') {
        setError(null); setMessage('');
        setResult(r.result);
        setAnswered(answer);
        setPhase('result');
        return;
      }
      setMessage('');
      setError(r.error);
      if (r.error === 'rate_limited') startCooldown(cooldownMs(r.retryAfterSec));
      // 只有结果未知与限流要原样再发；作答形状不对时放开控件，让学生改了再交
      if (!resubmitsSnapshot(r.error)) sent.current = null;
      if (!keepsTicket(r.error) && !needsNewItem(r.error)) setPhase('stopped');
    } finally {
      setBusy(false);
    }
  };

  const item = ready?.item ?? null;
  const toggle = (key: string) => setChoice((c) => item?.format === 'single' ? [key] : c.includes(key) ? c.filter((k) => k !== key) : [...c, key]);
  const locked = error !== null && resubmitsSnapshot(error);
  const errorText = error && error !== 'not_found' && error !== 'login' ? PRACTICE_ERROR[error] : error === 'not_found' ? PRACTICE_ERROR['unavailable'] : '';

  // 讲题对话：作答前要先看完提示，作答后没做对才能聊（学习服务另有同样的核对）。放在作答表单外面，作答前后是同一段对话
  const chatting = ready?.chat === true && (phase === 'item' ? !ready.hints || hintsDone
    : phase === 'result' && (result?.verdict === 'incorrect' || result?.verdict === 'partial'));

  return (
    <section className="practice-item" data-testid="practice-item" data-phase={phase} data-error={error ?? ''} aria-labelledby={ids.heading}>
      {phase === 'loading' ? <h2 id={ids.heading}><ProcessStatus stage="preparing" /></h2> : null}
      {phase === 'item' && ready && item ? (
        <form onSubmit={submit} noValidate data-format={item.format}>
          <h2 id={ids.heading} ref={heading} tabIndex={-1}>{C.itemHeading}</h2>
          <p className="muted"><span>{C.colRound}</span>{' '}<span data-value="round">{ready.round}</span></p>
          <ItemStem item={item} testId="practice-stem" />
          {item.format === 'text' ? (
            // 道法简答（specs/zhixing-practice-subjective）：多行输入，显示已写字数与上限；结果未知或限流后原样重发时同样锁住
            <TextAnswer id={ids.answer} countId={ids.count} label={C.textLabel} countLabel={C.textCount} value={text}
                        max={item.max_length ?? MAX_TEXT_ANSWER} disabled={locked} onChange={setText} />
          ) : item.format === 'fill' ? (
            <p className="diagnosis-field">
              <label htmlFor={ids.answer}>{C.answerLabel}</label>
              <input id={ids.answer} type="text" value={text} maxLength={200} autoComplete="off" disabled={locked}
                     onChange={(e) => setText(e.target.value)} />
            </p>
          ) : (
            <fieldset className="diagnosis-options" disabled={locked}>
              <legend>{item.format === 'single' ? C.choiceLegend : C.choiceLegendMulti}</legend>
              {(item.options ?? []).map((o, i) => {
                const rich = item.rich?.options?.[i];
                return (
                  <label key={o.key}>
                    <input type={item.format === 'single' ? 'radio' : 'checkbox'} name="practice-choice" value={o.key}
                           checked={choice.includes(o.key)} onChange={() => toggle(o.key)} />
                    {' '}<span data-value="option-key">{o.key}</span>{' '}
                    <span data-item-text="option">{rich && rich.key === o.key ? <RichRuns runs={rich.content} /> : o.text}</span>
                  </label>
                );
              })}
            </fieldset>
          )}
          {item.format === 'text' ? null : <SelfReportField value={sure} disabled={locked} onChange={setSure} />}
          {ready.hints ? (
            // 提交过一次（结果未知、限流）之后不再要提示：学习服务那边这次作答可能已经收下
            <HintLadder key={ready.ticket} csrf={csrf} student={student} subject={subject} ticket={ready.ticket} disabled={busy || locked}
                        onStop={(e) => { setMessage(''); setError(e); if (!needsNewItem(e)) setPhase('stopped'); }}
                        onEnd={() => setHintsDone(true)} />
          ) : null}
          <p className="diagnosis-actions">
            {error && needsNewItem(error) ? (
              <button type="button" onClick={() => void load()} data-testid="practice-new-item">{C.newItem}</button>
            ) : (
              <button type="submit" disabled={busy || cooling} data-cooldown={cooling ? 'on' : 'off'} data-testid="practice-submit">{locked ? C.retry : C.submit}</button>
            )}
          </p>
        </form>
      ) : null}
      {phase === 'result' && result ? (
        <div data-testid="practice-result" data-verdict={result.verdict ?? ''} data-pending-review={result.pending_review ? 'true' : 'false'}
             data-entry-status={result.entry.status}>
          <h2 id={ids.heading} ref={heading} tabIndex={-1}>{C.resultHeading}</h2>
          <p data-testid="practice-verdict">{result.pending_review || !result.verdict ? C.pendingReview : PRACTICE_VERDICT[result.verdict]}</p>
          <p data-testid="practice-after">
            {/* 简答等复核（waiting / pending_review）：只说复核之后才能继续，不显示下一轮时间 */}
            <span>{result.entry.waiting_reason === 'pending_review' ? PRACTICE_PENDING_REVIEW_WAIT.after : PRACTICE_AFTER[result.entry.status]}</span>
            {result.entry.status === 'waiting' && result.entry.waiting_reason !== 'pending_review' && result.entry.next_round_at ? (
              <>{' '}<span data-value="next-round-at">{shanghaiMinute(result.entry.next_round_at)}</span></>
            ) : null}
          </p>
          {result.verdict === 'correct' && result.entry.status === 'due' && (sure === 'unsure' || sure === 'guessed')
            ? <p data-testid="practice-kept-unsure">{C.keptUnsure}</p> : null}
          {item && answered ? <AnsweredItem item={item} answer={answered} testId="practice-answered" copy={C} /> : null}
          {result.entry.status === 'due' ? (
            <p className="diagnosis-actions"><button type="button" onClick={() => void load()} data-testid="practice-another">{C.another}</button></p>
          ) : null}
          {following?.kind === 'entry' ? <p><a href={`${listHref}/${following.entry}`} data-testid="practice-following">{C.following}</a></p> : null}
          {following?.kind === 'none' && result.entry.status !== 'due' ? <p data-testid="practice-all-done">{C.allDone}</p> : null}
          {lessonHref ? <p><a href={lessonHref} data-testid="practice-lesson">{LESSON.forItem}</a></p> : null}
        </div>
      ) : null}
      {chatting && ready ? (
        <TutorChat key={ready.ticket} csrf={csrf} student={student} subject={subject} ticket={ready.ticket} submitted={phase === 'result'}
                   disabled={phase === 'item' && (busy || locked)}
                   onStop={phase === 'item' ? (e) => { setMessage(''); setError(e); if (!needsNewItem(e)) setPhase('stopped'); } : null} />
      ) : null}
      {phase === 'empty' ? <h2 id={ids.heading} ref={heading} tabIndex={-1} data-testid="practice-empty">{C.itemUnavailable}</h2> : null}
      {phase === 'stopped' ? <h2 id={ids.heading} ref={heading} tabIndex={-1} data-testid="practice-stopped">{errorText}</h2> : null}
      <p role="status" data-testid="practice-status">{busy ? <ProcessStatus stage="submitting" /> : phase === 'item' && error ? errorText : message}</p>
      <p><a href={listHref} data-testid="practice-back-to-list">{C.backToList}</a></p>
    </section>
  );
}
