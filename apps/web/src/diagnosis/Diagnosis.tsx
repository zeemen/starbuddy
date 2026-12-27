'use client';
// 数学自适应诊断组件（SIE-02a，spec 设计要点 5）：计时、暂停与续做、每题前复用“能做对吗”探针（ConfidenceProbe，可跳过）、
// 过程题与讲解题的多行输入、道法简答的多行作答框（显示字数上限，specs/zhixing-diagnosis-session PR 3）、结束页不给结论（作答过过程题才说“老师会看你的过程”，否则中性文案）；宵禁时段只说“今天先到这里”。
//   - 数据全部经 api（服务端 action → BFF）；组件不直连 BFF，不知道题号、节点、答案；
//   - 诊断中不显示任何评价，连对错也不显示；结束页不给结论（规则 11）；
//   - 计时只算看题作答的时间：探针、暂停都不计；暂停时把这道题已用的秒数交给服务端，续做时接着算；
//   - 原生表单控件，键盘可操作；选项用 fieldset + legend，输入框都有 label；状态提示走 role="status"。
// 文案全部在 copy.ts（过禁语检查）。
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { Answer, AnswerOutcome, DiagnosisView } from '../lib/diagnosis.ts';
import { ConfidenceProbe } from '../probe/ConfidenceProbe.tsx';
import type { Prediction } from '../probe/copy.ts';
import { RichParagraphs, RichRuns } from '../shell/RichItem.tsx';
import { cooldownMs } from '../lib/retry-after.ts';
import { useCooldown } from '../practice/use-cooldown.ts';
import { ProcessStatus } from '../shell/ProcessStatus.tsx';
import type { ProcessStage } from '../shell/process-status.ts';
import { DIAGNOSIS_COPY, formatDuration, type DiagnosisCopy } from './copy.ts';
import { MAX_TEXT_ANSWER } from './limits.ts';
import { nextAfterProbe, type ProbeOutcome } from './probe-retry.ts';

/**
 * curfew：宵禁时段（服务端已把会话置为暂停），组件停在“今天先到这里”。
 * restart：会话中途届别被改（BFF 409 SESSION_INCONSISTENT、reason = grade_changed，迁移 0049），值是要放弃的会话 ID；
 * 组件停在“重新开始”，点了先放弃这个会话（这类放弃退回额度）再开新会话，不会卡在旧会话上
 */
export interface DiagnosisApi {
  start(): Promise<{ ok: boolean; sessionId?: string; curfew?: boolean; restart?: string }>;
  current(sessionId: string): Promise<{ ok: boolean; view?: DiagnosisView; curfew?: boolean; restart?: string }>;
  probe(sessionId: string, seq: number, prediction: Prediction): Promise<ProbeOutcome>;
  answer(sessionId: string, seq: number, answer: Answer, work: string | null, elapsedSec: number): Promise<AnswerOutcome>;
  pause(sessionId: string, seq: number | null, stepElapsedSec: number): Promise<{ ok: boolean }>;
  abandon(sessionId: string): Promise<{ ok: boolean }>;
}

type Phase = 'loading' | 'probe' | 'item' | 'paused' | 'finished' | 'curfew' | 'restart' | 'unavailable';

/** copy：按学科的整套文案（数学缺省 DIAGNOSIS_COPY；道法见 copy.ts 的 diagnosisCopyFor） */
export function Diagnosis({ api, copy: C = DIAGNOSIS_COPY }: { api: DiagnosisApi; copy?: DiagnosisCopy }) {
  const ids = { stem: useId(), work: useId(), answer: useId(), timer: useId(), count: useId() };
  const [phase, setPhase] = useState<Phase>('loading');
  const [session, setSession] = useState<string | null>(null);
  const [view, setView] = useState<DiagnosisView | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  // 等待中的动作（specs/process-status）：作答请求进行中 submitting、作答成功后读下一题 next、答完探针读题 preparing；为空时状态行照常显示 message
  const [pending, setPending] = useState<ProcessStage | null>(null);
  const [text, setText] = useState('');
  const [work, setWork] = useState('');
  const [choice, setChoice] = useState<string[]>([]);
  const [, tick] = useState(0);
  const stepStartedAt = useRef<number | null>(null);   // 这道题开始计时的时刻（看题时）
  const skippedProbe = useRef<number | null>(null);    // 这一步已跳过探针
  const retriedProbe = useRef<number | null>(null);    // 这一步的探针已因可重试的失败冷却过一次（specs/diagnosis-probe-retry）
  const { cooling: probeCooling, start: startProbeCooldown } = useCooldown();
  // 作答被闸门拒或被限流后提交按钮的冷却（specs/diagnosis-answer-cooldown）：不限次、不自动重发，作答与过程原样留着；换题时清掉
  const { cooling: answerCooling, start: startAnswerCooldown, clear: clearAnswerCooldown } = useCooldown();
  const heading = useRef<HTMLHeadingElement>(null);
  const started = useRef(false);

  const stepElapsed = (): number => {
    const base = view?.step?.step_elapsed_sec ?? 0;
    return stepStartedAt.current === null ? base : base + Math.floor((Date.now() - stepStartedAt.current) / 1000);
  };

  const show = useCallback((v: DiagnosisView) => {
    setView(v);
    setText(''); setWork(''); setChoice([]);
    clearAnswerCooldown();
    stepStartedAt.current = null;
    if (v.status === 'finished' || v.status === 'abandoned') return setPhase('finished');
    if (v.status === 'paused') return setPhase('paused');
    if (!v.step) return setPhase('unavailable');
    if (!v.step.probe_recorded && skippedProbe.current !== v.step.seq) return setPhase('probe');
    stepStartedAt.current = Date.now();
    setPhase('item');
  }, [clearAnswerCooldown]);

  const toCurfew = useCallback(() => {
    stepStartedAt.current = null;
    setMessage('');
    setPhase('curfew');
  }, []);

  // 会话中途届别被改：记下要放弃的会话，停在“重新开始”
  const [restartId, setRestartId] = useState<string | null>(null);
  const toRestart = useCallback((sid: string) => {
    stepStartedAt.current = null;
    setRestartId(sid);
    setMessage('');
    setPhase('restart');
  }, []);

  const load = useCallback(async (sid: string) => {
    const r = await api.current(sid);
    if (r.curfew) return toCurfew();
    if (r.restart) return toRestart(r.restart);
    if (!r.ok || !r.view) {
      setMessage(C.notSaved);
      return;
    }
    setMessage('');
    show(r.view);
  }, [api, show, toCurfew, toRestart]);

  const begin = useCallback(async () => {
    setPhase('loading');
    const s = await api.start();
    if (s.curfew) return toCurfew();
    if (s.restart) return toRestart(s.restart);
    if (!s.ok || !s.sessionId) return setPhase('unavailable');
    setSession(s.sessionId);
    await load(s.sessionId);
  }, [api, load, toCurfew, toRestart]);

  // 重新开始：先放弃届别变化前的会话（BFF 退回额度），再开新会话
  const restart = async () => {
    if (!restartId || busy) return;
    setBusy(true);
    try {
      const r = await api.abandon(restartId);
      if (!r.ok) return setMessage(C.notSaved);
      setRestartId(null);
      setSession(null);
      setView(null);
      await begin();
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void begin();
  }, [begin]);

  // 计时：看题作答时每秒刷新一次显示
  useEffect(() => {
    if (phase !== 'item') return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [phase]);

  useEffect(() => {
    if (phase === 'item' || phase === 'finished' || phase === 'paused' || phase === 'curfew' || phase === 'restart') heading.current?.focus();
  }, [phase, view?.step?.seq]);

  const onPredict = async (p: Prediction) => {
    if (!session || !view?.step) return;
    const seq = view.step.seq;
    const r = await api.probe(session, seq, p);
    const next = nextAfterProbe(r, retriedProbe.current === seq);
    if (next === 'curfew') return toCurfew();
    if (next === 'cooldown') {
      // 可重试的失败、这一步还没重试过：探针留在原处，按 retry-after 冷却后由学生再选一次或跳过（不自动重发）
      retriedProbe.current = seq;
      setMessage(C.notSaved);
      startProbeCooldown(cooldownMs(r.retryAfterSec));
      return;
    }
    if (next === 'skip') skippedProbe.current = seq;  // 没记下也不挡做题
    setMessage('');
    setPending('preparing');
    try {
      await load(session);
    } finally {
      setPending(null);
    }
  };
  const onSkip = () => {
    if (!view?.step) return;
    skippedProbe.current = view.step.seq;
    setMessage('');
    show(view);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!session || !view?.step || busy || answerCooling) return;
    const step = view.step;
    const answer: Answer | null = step.item.format === 'fill' || step.item.format === 'text' ? (text.trim() ? { text: text.trim() } : null)
      : (choice.length ? { choice } : null);
    if (!answer) return setMessage(C.needAnswer);
    const needsWork = step.kind !== 'adaptive';
    if (needsWork && !work.trim()) return setMessage(C.needWork);
    setBusy(true);
    setMessage('');
    setPending('submitting');
    try {
      const r = await api.answer(session, step.seq, answer, needsWork ? work : null, Math.min(7200, stepElapsed()));
      if (r.curfew) return toCurfew();
      if (r.restart) return toRestart(r.restart);
      if (!r.ok) {
        // 可重试的失败（闸门被拒、限流、断连）：按 retry-after 冷却提交按钮；再交时学习服务对同一步、内容相同的作答回原结果，不会算两次
        if (r.retryable === true) startAnswerCooldown(cooldownMs(r.retryAfterSec));
        return setMessage(C.notSaved);
      }
      setMessage('');
      setPending('next');
      await load(session);
    } finally {
      setPending(null);
      setBusy(false);
    }
  };

  const pause = async () => {
    if (!session || busy) return;
    setBusy(true);
    try {
      const seq = phase === 'item' ? view?.step?.seq ?? null : null;
      const r = await api.pause(session, seq, Math.min(7200, stepElapsed()));
      if (!r.ok) return setMessage(C.notSaved);
      stepStartedAt.current = null;
      setMessage('');
      setPhase('paused');
    } finally {
      setBusy(false);
    }
  };

  const total = (view?.elapsed_sec ?? 0) + (phase === 'item' ? stepElapsed() : 0);
  const step = view?.step ?? null;
  const textMax = step?.item.max_length ?? MAX_TEXT_ANSWER;
  const toggle = (key: string) => setChoice((c) => step?.item.format === 'single' ? [key]
    : c.includes(key) ? c.filter((k) => k !== key) : [...c, key]);

  return (
    <section className="diagnosis" data-testid="diagnosis" data-phase={phase} aria-labelledby={ids.stem + '-h'}>
      <h2 id={ids.stem + '-h'}>{C.heading}</h2>
      {phase === 'loading' || phase === 'probe' ? <p className="muted">{C.intro}</p> : null}
      {view && phase !== 'finished' && phase !== 'unavailable' && phase !== 'curfew' && phase !== 'restart' ? (
        <p className="diagnosis-timer">
          <span id={ids.timer}>{C.timerLabel}</span>{' '}
          <span role="timer" aria-labelledby={ids.timer} data-testid="diagnosis-timer">
            {C.timerOf(formatDuration(total), formatDuration(view.time_budget_sec))}
          </span>
        </p>
      ) : null}
      {phase === 'loading' ? <p><ProcessStatus stage="preparing" /></p> : null}
      {phase === 'probe' && step ? (
        <>
          <p className="muted">{C.stepLabel(step.seq)}</p>
          <ConfidenceProbe onAnswer={onPredict} onSkip={onSkip} cooling={probeCooling} />
        </>
      ) : null}
      {phase === 'item' && step ? (
        <form onSubmit={submit} className="diagnosis-item" data-kind={step.kind} noValidate>
          <h3 ref={heading} tabIndex={-1}>{C.stemHeading}（{C.stepLabel(step.seq)}）</h3>
          {step.item.rich ? (
            <div data-testid="diagnosis-stem" className="item-rich"><RichParagraphs stem={step.item.rich.stem} /></div>
          ) : step.item.format === 'text' ? (
            // 道法简答：材料与设问是题面的几段（present_item 的段落，纯文字兜底按换行分段）
            <div data-testid="diagnosis-stem">{step.item.stem.split('\n').map((para, i) => <p key={i}>{para}</p>)}</div>
          ) : (
            <p data-testid="diagnosis-stem">{step.item.stem}</p>
          )}
          {step.kind !== 'adaptive' ? (
            <>
              <p>{step.kind === 'process' ? C.processHint : C.explainHint}</p>
              <p className="diagnosis-field">
                <label htmlFor={ids.work}>{step.kind === 'process' ? C.processLabel : C.explainLabel}</label>
                <textarea id={ids.work} rows={8} value={work} maxLength={20000} onChange={(e) => setWork(e.target.value)} />
              </p>
            </>
          ) : null}
          {step.item.format === 'text' ? (
            // 道法简答：多行输入，显示已写字数与上限（上限来自题面视图，BFF 再按会话的学科核对）
            <p className="diagnosis-field">
              <label htmlFor={ids.answer}>{C.textLabel ?? C.answerLabel}</label>
              <textarea id={ids.answer} rows={8} value={text} maxLength={textMax} aria-describedby={ids.count}
                        onChange={(e) => setText(e.target.value)} />
              <span id={ids.count} className="muted" data-testid="diagnosis-text-count">
                {(C.textCount ?? ((used: number, max: number) => `${used} / ${max}`))(text.length, textMax)}
              </span>
            </p>
          ) : step.item.format === 'fill' ? (
            <p className="diagnosis-field">
              <label htmlFor={ids.answer}>{C.answerLabel}</label>
              <input id={ids.answer} type="text" value={text} maxLength={200} autoComplete="off" onChange={(e) => setText(e.target.value)} />
            </p>
          ) : (
            <fieldset className="diagnosis-options">
              <legend>{step.item.format === 'single' ? C.choiceLegend : C.choiceLegendMulti}</legend>
              {(step.item.options ?? []).map((o, i) => {
                const rich = step.item.rich?.options?.[i];
                return (
                  <label key={o.key}>
                    <input type={step.item.format === 'single' ? 'radio' : 'checkbox'} name={`choice-${step.seq}`} value={o.key}
                           checked={choice.includes(o.key)} onChange={() => toggle(o.key)} />
                    {' '}<span>{o.key}.</span>{' '}
                    {/* 选项文字整块包起来：label 是 flex，不包的话文字与公式的每一段各成一列（真题的选项多是混排） */}
                    <span data-item-text="option">{rich && rich.key === o.key ? <RichRuns runs={rich.content} /> : o.text}</span>
                  </label>
                );
              })}
            </fieldset>
          )}
          <p className="diagnosis-actions">
            <button type="submit" disabled={busy || answerCooling} data-cooldown={answerCooling ? 'on' : 'off'}>{C.submit}</button>
          </p>
        </form>
      ) : null}
      {phase === 'paused' ? (
        <>
          <h3 ref={heading} tabIndex={-1}>{C.paused}</h3>
          <p className="diagnosis-actions"><button type="button" onClick={() => void begin()}>{C.resume}</button></p>
        </>
      ) : null}
      {phase === 'finished' ? (
        <h3 ref={heading} tabIndex={-1} data-testid="diagnosis-finished">
          {view?.status === 'finished' && view.process_tasks ? C.finished : C.endedNeutral}
        </h3>
      ) : null}
      {phase === 'curfew' ? <h3 ref={heading} tabIndex={-1} data-testid="diagnosis-curfew">{C.curfew}</h3> : null}
      {phase === 'restart' ? (
        <>
          <h3 ref={heading} tabIndex={-1} data-testid="diagnosis-restart">{C.gradeChanged}</h3>
          <p className="diagnosis-actions"><button type="button" disabled={busy} onClick={() => void restart()}>{C.restart}</button></p>
        </>
      ) : null}
      {phase === 'unavailable' ? <p>{C.unavailable}</p> : null}
      {phase === 'probe' || phase === 'item' ? (
        <p className="diagnosis-actions"><button type="button" className="diagnosis-pause" disabled={busy} onClick={() => void pause()}>{C.pause}</button></p>
      ) : null}
      <p role="status">{pending ? <ProcessStatus stage={pending} /> : message}</p>
    </section>
  );
}
