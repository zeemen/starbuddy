'use client';
// 点点课堂外入口面板（specs/diandian-entry-intent PR 4；点点规格书 4.15）：学生打一道题 → server action 转 BFF 判意图 → 按决定显示：
//   - route：一句交接句 + 去这一科（要提示去再练页，好好学去科目页；按科目跳，知识点暂不用）；
//   - choose：一句一问的选择卡，四个选项：要提示、好好学（都是链接）、先不弄（关掉，不记任何东西）、
//     想找人说说（specs/diandian-entry-talk：马上显示转介话术，同时留一条转介记录；记不进去学生也看不出差别）；
//   - referral：登记表里的转介话术，下面一行小字说明会留记录（specs/referral-student-notice）；back_to_study：一句引回学习；close：直接关掉。
// 点点不答题：面板只显示固定文案，不显示学习服务、模型返回的任何文字（BFF 也只回编码）。
// 学生打的原文只在组件内存里：不进地址栏、不写浏览器存储；关掉面板即清空。选择不记偏好、不改下次默认。
// 文案全部在 src/shell/copy.ts（DIANDIAN_ENTRY、DIANDIAN_ENTRY_ERROR；转介话术用登记表原文）。
import { useRef, useState, type FormEvent } from 'react';
import { DIANDIAN_ENTRY as C, DIANDIAN_ENTRY_ERROR as E, DIANDIAN_REFERRAL, REFERRAL_NOTICE, SUBJECT_LABEL } from '../shell/copy.ts';
import { ProcessStatus } from '../shell/ProcessStatus.tsx';
import { entryIntentAction, entryReferralAction, type EntryOutcome } from './actions.ts';
import { MAX_TEXT_CHARS, targets, textOk } from './view.ts';

type State = { kind: 'idle' } | { kind: 'sending' } | EntryOutcome;

export function EntryPanel({ csrf, student }: { csrf: string; student: string }) {
  const [text, setText] = useState('');
  const [state, setState] = useState<State>({ kind: 'idle' });
  const root = useRef<HTMLDivElement>(null);

  const reset = () => { setText(''); setState({ kind: 'idle' }); };
  const close = () => {
    reset();
    const d = root.current?.closest('details');
    if (d) d.open = false;
  };

  /** 不等服务器就显示话术：学生主动开口时不该看到等待或报错 */
  const talk = () => {
    setText('');
    setState({ kind: 'decision', view: { decision: 'referral', intent: null, subject: null }, hrefs: targets(student, null, false) });
    void entryReferralAction(csrf, student).catch(() => {});
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!textOk(text) || state.kind === 'sending') return;
    setState({ kind: 'sending' });
    let out: EntryOutcome;
    try {
      out = await entryIntentAction(csrf, student, text);
    } catch {
      // 结果未知：与学习服务不可用同样出不带科目的选择卡
      out = { kind: 'decision', view: { decision: 'choose', intent: null, subject: null }, hrefs: targets(student, null, false) };
    }
    if (out.kind === 'decision' && out.view.decision === 'close') close();
    else setState(out);
  };

  return (
    <div className="diandian-entry" ref={root} data-testid="diandian-entry">
      {state.kind === 'idle' || state.kind === 'sending' ? (
        <form onSubmit={submit}>
          <label htmlFor="diandian-entry-text">{C.label}</label>
          <textarea id="diandian-entry-text" data-testid="diandian-entry-text" value={text} maxLength={MAX_TEXT_CHARS} rows={3}
            placeholder={C.placeholder} aria-describedby="diandian-entry-limit" disabled={state.kind === 'sending'}
            onChange={(e) => setText(e.target.value)} />
          <span id="diandian-entry-limit" className="hint">{C.limit}</span>
          <button type="submit" data-testid="diandian-entry-send" disabled={!textOk(text) || state.kind === 'sending'}>{C.send}</button>
          <div role="status">{state.kind === 'sending' ? <ProcessStatus stage="preparing" /> : null}</div>
        </form>
      ) : (
        <div role="status" data-testid="diandian-entry-reply">
          <Reply state={state} student={student} close={close} talk={talk} />
          {state.kind === 'decision' && state.view.decision === 'choose' ? null : (
            <button type="button" data-testid="diandian-entry-again" onClick={reset}>{C.again}</button>
          )}
        </div>
      )}
    </div>
  );
}

function Reply({ state, student, close, talk }: { state: EntryOutcome; student: string; close: () => void; talk: () => void }) {
  // 点之前就要看得到会留记录：小字紧跟在按钮下面，读屏时随按钮一起读出
  const talkButton = <button type="button" data-testid="diandian-entry-talk" aria-describedby="diandian-entry-talk-notice" onClick={talk}>{C.talk}</button>;
  const talkNotice = <p id="diandian-entry-talk-notice" className="referral-notice" data-testid="diandian-entry-talk-notice">{REFERRAL_NOTICE.before}</p>;
  if (state.kind === 'error') {
    return (
      <>
        <p data-testid="diandian-entry-error" data-error={state.error}>
          {E[state.error]}
          {state.error === 'no_subjects' ? <> <a href={`/s/${student}/learn`} data-testid="diandian-entry-pick">{C.pickSubject}</a></> : null}
        </p>
        {/* 休息时间、没开科目、问得太快时出不了选择卡：这一项单独给 */}
        {state.error === 'not_found' ? null : <><p>{talkButton}</p>{talkNotice}</>}
      </>
    );
  }
  const { view, hrefs } = state;
  const subject = view.subject ? <span data-testid="diandian-entry-subject" data-subject={view.subject}>{SUBJECT_LABEL[view.subject]}</span> : null;
  switch (view.decision) {
    case 'route':
      return (
        <p data-testid="diandian-entry-route" data-intent={view.intent}>
          {C.handoff} {subject} <a href={hrefs[view.intent!]} data-testid="diandian-entry-go">{C.go}</a>
        </p>
      );
    case 'choose':
      return (
        <div data-testid="diandian-entry-choose">
          <p>{C.choose}</p>
          {subject ?? <p className="hint">{C.pickSubject}</p>}
          <ul className="diandian-entry-options">
            <li><a href={hrefs.hint} data-testid="diandian-entry-hint">{C.hint}</a></li>
            <li><a href={hrefs.learn} data-testid="diandian-entry-learn">{C.learn}</a></li>
            <li><button type="button" data-testid="diandian-entry-later" onClick={close}>{C.later}</button></li>
            <li>{talkButton}</li>
          </ul>
          {talkNotice}
        </div>
      );
    case 'referral':
      return (
        <>
          <p data-testid="diandian-entry-referral">{DIANDIAN_REFERRAL}</p>
          <p className="referral-notice" data-testid="diandian-entry-referral-notice">{REFERRAL_NOTICE.after}</p>
        </>
      );
    case 'back_to_study':
      return <p data-testid="diandian-entry-back">{C.back_to_study}</p>;
    default:
      return null;
  }
}
