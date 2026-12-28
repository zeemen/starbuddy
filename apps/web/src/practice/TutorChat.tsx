'use client';
// 讲题对话（specs/t5-tutoring 第三节）：学生就这道题打字，老师回一句。
//   - 老师的话经阿鸦适配器检查过才到这里，这里只把 $…$ 之间按公式排版；双方的话都放在 data-item-text 里；
//   - 票据与历史（BFF 封装的不透明串）只在组件内存；不写浏览器存储，刷新就没了；
//   - 没收到回话时锁住这句话，原样再发：BFF 找回同一笔预留，不重复扣时长；
//   - 标题下面一直写着这是 AI（规格第 7 条）；
//   - 老师最近一段回话的每一句后面有“这句没看懂”：点了只把这一句引进学生自己的下一条消息，不自动发（specs/tutor-quote）；
//   - 回的是转介话术时，下面加一行小字说明会留记录（specs/referral-student-notice），不算老师说的话。
import { Fragment, useId, useRef, useState, type FormEvent } from 'react';
import { PRACTICE_CHAT as C, PRACTICE_CHAT_ERROR, REFERRAL_NOTICE } from '../shell/copy.ts';
import { RichRuns } from '../shell/RichItem.tsx';
import type { RichInline } from '../lib/rich-item.ts';
import { chatPracticeAction } from './actions.ts';
import { chatMessage, chatRoom, replySentences, stopsItem, type ChatError, type UiError } from './view.ts';

/** quotable：老师自己写的回话才给引；固定的话与转介话术不给 */
interface Round { quote: RichInline[] | null; said: string; reply: RichInline[]; quotable: boolean; referral: boolean }

export function TutorChat({ csrf, student, subject, ticket, submitted, disabled, onStop }: {
  csrf: string; student: string; subject: string; ticket: string; submitted: boolean; disabled: boolean;
  /** 作答前遇到宵禁、票据失效等：这道题做不下去了，交给外层；作答后为空，只结束对话 */
  onStop: ((e: UiError) => void) | null;
}) {
  const ids = { heading: useId(), input: useId() };
  const input = useRef<HTMLTextAreaElement>(null);
  const [rounds, setRounds] = useState<Round[]>([]);
  const [history, setHistory] = useState<string | null>(null);
  const [remaining, setRemaining] = useState<number | null>(null);
  const [text, setText] = useState('');
  const [quote, setQuote] = useState<RichInline[] | null>(null);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<ChatError | null>(null);
  const over = remaining === 0 || error === 'limit';
  const ended = over || error === 'quota' || error === 'broken' || error === 'unavailable';
  const locked = error === 'retry';
  const said = chatMessage(C.quoted, quote, text);
  const room = chatRoom(C.quoted, quote);

  const pick = (s: RichInline[] | null) => {
    setQuote(s);
    setText((t) => [...t].slice(0, chatRoom(C.quoted, s)).join(''));
    input.current?.focus();
  };

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (said === '' || asking || disabled || ended) return;
    setAsking(true);
    try {
      const r = await chatPracticeAction(csrf, student, subject, ticket, said, history);
      if (r.kind === 'chat') {
        setRounds((x) => [...x, { quote, said: text.trim(), reply: r.chat.runs, quotable: r.chat.status === 'reply', referral: r.chat.status === 'referral' }]);
        setHistory(r.chat.history);
        setRemaining(r.chat.remaining);
        setText('');
        setQuote(null);
        setError(null);
      } else if (r.error in PRACTICE_CHAT_ERROR || r.error === 'limit') {
        setError(r.error as ChatError);
      } else if (onStop && stopsItem(r.error as UiError)) {
        onStop(r.error as UiError);
      } else {
        setError('unavailable');
      }
    } catch {
      setError('retry');  // 请求断在半路：不知道收下没有
    } finally {
      setAsking(false);
    }
  };

  return (
    <section className="practice-chat" data-testid="practice-chat" aria-labelledby={ids.heading}>
      <h3 id={ids.heading}>{C.heading}</h3>
      <p className="muted"><span data-testid="practice-chat-ai">{C.disclosure}</span></p>
      <p className="muted"><span>{C.cost}</span>{submitted ? null : <>{' '}<span>{C.counts}</span></>}</p>
      <ol aria-live="polite" data-testid="practice-chat-list">
        {rounds.map((r, i) => (
          <li key={i}>
            {r.quote ? <p><strong>{C.me}</strong>{' '}<span>{C.quoted}</span><span data-item-text="chat"><RichRuns runs={r.quote} /></span></p> : null}
            {r.said === '' ? null : <p><strong>{C.me}</strong>{' '}<span data-item-text="chat">{r.said}</span></p>}
            {r.quotable && !ended && i === rounds.length - 1 ? (
              <p><strong>{C.tutor}</strong>{' '}{replySentences(r.reply).map((s, k) => (
                <Fragment key={k}>
                  <span id={`${ids.input}-${k}`} data-item-text="chat"><RichRuns runs={s} /></span>{' '}
                  <button type="button" disabled={locked || asking || disabled} aria-describedby={`${ids.input}-${k}`} onClick={() => pick(s)}
                          data-testid="practice-chat-pick">{C.pick}</button>{' '}
                </Fragment>
              ))}</p>
            ) : <p><strong>{C.tutor}</strong>{' '}<span data-item-text="chat"><RichRuns runs={r.reply} /></span></p>}
            {r.referral ? <p className="referral-notice" data-testid="practice-chat-referral-notice">{REFERRAL_NOTICE.after}</p> : null}
          </li>
        ))}
      </ol>
      {ended ? null : (
        <form onSubmit={send} noValidate>
          {quote ? (
            <p data-testid="practice-chat-quote">
              <span>{C.quoted}</span><span data-item-text="chat"><RichRuns runs={quote} /></span>{' '}
              <button type="button" disabled={locked || asking} onClick={() => pick(null)} data-testid="practice-chat-unpick">{C.unpick}</button>
            </p>
          ) : null}
          <label htmlFor={ids.input}>{C.label}</label>
          <textarea ref={input} id={ids.input} rows={3} value={text} disabled={locked || asking} data-testid="practice-chat-input"
                    onChange={(e) => setText([...e.target.value].slice(0, room).join(''))} />
          <p className="diagnosis-actions">
            <button type="submit" disabled={asking || disabled || said === ''} data-testid="practice-chat-send">{locked ? C.resend : C.send}</button>
          </p>
          {remaining === null ? null : <p className="muted"><span>{C.remaining}</span>{' '}<span data-value="chat-remaining">{remaining}</span></p>}
        </form>
      )}
      <p role="status" data-testid="practice-chat-note">
        {asking ? C.waiting : over ? (submitted ? C.limitAfter : C.limitBefore) : error ? PRACTICE_CHAT_ERROR[error] : ''}
      </p>
    </section>
  );
}
