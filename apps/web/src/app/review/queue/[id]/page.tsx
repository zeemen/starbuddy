// 复核任务详情（specs/review-queue-sprint2 设计要点 2）：任务字段、来源（判分的逐维分表，或判断的模板与状态），按状态给出领取、放回、结案。
// 可见范围：只有不透明学生指针（student_ref）与结构化判分、证据 ID 数；不显示任何可识别信息。
// 作答原文（specs/review-answer-view PR 2）：本人已领取、尚未结案的判分任务另有“查看作答原文”按钮（AnswerPanel），点了才取、每次留审计；
// 本页服务端渲染不取原文。
// 诊断过程观察（SIE-02a）：显示过程原文证据的引用；原文只给 staff，经审核台后端取——审核台的库角色目前读不到证据表，
// 显示“原文待授权”（lessons 待人确认），不另开家长 / 学生可见的途径。
// 结案只写码，不改分、不改掌握、不改判断（设计要点 3）；是否本人领取、结案码是否适用都由库函数核对，前端只按状态显示操作。
// 改判（specs/review-regrade PR 3）：结案码下拉不列“需要改判”；判分任务另有改判表单（结论、总分、原因码），在作答原文读出来之后才显示；
// 改判只写改判记录并结案，改判后的判分由学习服务写出。已结案的判分任务显示改判记录（结论、总分、原因码、是否已写出）。
import { notFound, redirect } from 'next/navigation';
import { currentSession } from '../../../../lib/review-session.ts';
import {
  JUDGED_BY_LABEL, QUEUE_RESULT_LABEL, canViewAnswer, QUEUE_STATUS_LABEL, SOURCE_KIND_LABEL, SUBJECTS, VERDICT_LABEL, assignmentLabel, formatTime,
  isTaskId, queueTask, reasonLabel, resolutionCodes, type ClaimSource, type DiagnosisStepSource, type GradeSource, type QueueTask,
  type ResolutionCode, REGRADE_RESOLUTION_CODE, REGRADE_RESULT_LABEL, REGRADE_VERDICTS, regradeReasons, type RegradeReason,
} from '../../../../lib/review.ts';
import { ActionForm } from '../../ActionForm.tsx';
import { TableScroll } from '../../TableScroll.tsx';
import { regradeTaskAction, releaseTaskAction, resolveTaskAction, takeTaskAction } from '../../actions.ts';
import { AnswerPanel } from './AnswerPanel.tsx';
import { RegradeRecord } from './RegradeRecord.tsx';

export const dynamic = 'force-dynamic';

const num = (v: number | null | undefined): string => (v === null || v === undefined ? '—' : String(v));

function GradeView({ g }: { g: GradeSource }) {
  return (
    <section aria-labelledby="h-grade" data-testid="grade-source">
      <h2 id="h-grade">判分</h2>
      <ul>
        <li>结论：{VERDICT_LABEL[g.verdict] ?? g.verdict} · 总分 {num(g.score_total)} / {g.max_total} · 置信度 {g.confidence}
          {g.calibrated ? '（已校准）' : '（未校准）'}{g.superseded ? ' · 已被新判分取代' : ''}</li>
        <li>判分时的复核原因：{g.review_reasons.length ? g.review_reasons.map(reasonLabel).join('、') : '—'}</li>
        <li>评分版本 <code>{g.rubric_version}</code> · 来源版本 <code>{g.source_version}</code> · 模型版本 <code>{g.model_version}</code></li>
        <li>证据 ID {g.evidence_ids.length} 个 · 判分时间 {formatTime(g.created_at)}</li>
      </ul>
      {g.dimensions.length === 0 ? <p>没有逐维分</p> : (
        <TableScroll captionId="dimensions-caption">
          <table className="review-table" data-testid="dimensions">
            <caption id="dimensions-caption">逐维分</caption>
            <thead>
              <tr><th scope="col">维度</th><th scope="col">分数 / 满分</th><th scope="col">判定方式</th><th scope="col">主观</th>
                <th scope="col">置信度</th><th scope="col">证据 ID 数</th></tr>
            </thead>
            <tbody>
              {g.dimensions.map((d) => (
                <tr key={d.dimension_id} data-dimension={d.dimension_id}>
                  <td><code>{d.dimension_id}</code>{d.rule_ref ? <span className="muted">（{d.rule_ref}）</span> : null}</td>
                  <td>{num(d.score)} / {d.max_score}</td>
                  <td>{JUDGED_BY_LABEL[d.judged_by] ?? d.judged_by}</td>
                  <td>{d.subjective ? '是' : '否'}</td>
                  <td>{d.confidence}</td>
                  <td>{d.evidence_ids.length}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      )}
    </section>
  );
}

function ClaimView({ c }: { c: ClaimSource }) {
  return (
    <section aria-labelledby="h-claim" data-testid="claim-source">
      <h2 id="h-claim">判断（画像异议）</h2>
      <ul>
        <li>模板 <code>{c.template_key}@{c.template_version}</code> · 对象类型 {c.target_type}</li>
        <li>状态 {c.status} · 置信度 {c.confidence} · 来源 {c.source_type}{c.model_version ? <> · 模型版本 <code>{c.model_version}</code></> : null}</li>
        <li>证据 ID {c.evidence_ids.length} 个 · 建立时间 {formatTime(c.created_at)}</li>
      </ul>
    </section>
  );
}

function DiagnosisStepView({ d }: { d: DiagnosisStepSource }) {
  return (
    <section aria-labelledby="h-diagnosis" data-testid="diagnosis-step-source">
      <h2 id="h-diagnosis">诊断步骤（过程观察）</h2>
      <ul>
        <li>任务 {d.kind === 'process' ? '写出全过程' : '讲给老师听'} · 知识节点 <code>{d.node_id}</code> · 题目 <code>{d.item_id ?? '—'}</code></li>
        <li>最终答案的判分：{d.verdict ? VERDICT_LABEL[d.verdict] ?? d.verdict : '—'} · 证据 ID {d.evidence_ids?.length ?? 0} 个
          · 作答时间 {formatTime(d.answered_at)}</li>
        <li>过程原文证据 {d.work_evidence_id ? <code data-testid="work-evidence-id">{d.work_evidence_id}</code> : '—'}</li>
      </ul>
      <h3>{d.kind === 'process' ? '学生写的过程' : '学生讲给老师听的内容'}</h3>
      {/* 库函数不给过程原文（specs/review-task-source-models）：授权方式定下来之前一律显示待授权 */}
      <p className="muted" data-testid="work-text-pending">原文待授权：审核台暂时读不到过程原文（需人确认授权方式后开放），可先按证据 ID 记录。</p>
      <p className="muted">过程部分不自动评分；结案只记“已看过程并记录”或“无需处理”，不改分、不改掌握。</p>
    </section>
  );
}

/** 改判表单（specs/review-regrade 第三节第 6 条）：只改结论与总分，原因只选白名单码；满分取自原判分。
 *  由 AnswerPanel 在原文读出来之后显示；是否看过原文、总分与结论是否一致等由库函数核对 */
function RegradeForm({ t, g, reasons }: { t: QueueTask; g: GradeSource; reasons: RegradeReason[] }) {
  return (
    <section aria-labelledby="h-regrade" data-testid="regrade-section">
      <h3 id="h-regrade">改判</h3>
      <ActionForm action={regradeTaskAction} labels={REGRADE_RESULT_LABEL} testId="regrade">
        <input type="hidden" name="task" value={t.id} />
        <fieldset>
          <legend>新结论</legend>
          {REGRADE_VERDICTS.map((v) => (
            <label key={v}><input type="radio" name="verdict" value={v} required /> {VERDICT_LABEL[v]}</label>
          ))}
        </fieldset>
        <p>
          <label htmlFor="regrade-score">新总分（满分 {g.max_total}）</label>{' '}
          <input id="regrade-score" name="score_total" type="text" inputMode="decimal" required autoComplete="off"
            pattern="(0|[1-9][0-9]{0,3})(\.[0-9]{1,2})?" />
        </p>
        <p>
          <label htmlFor="regrade-reason">改判原因</label>{' '}
          <select id="regrade-reason" name="reason_code" defaultValue="" required>
            <option value="" disabled>请选择</option>
            {reasons.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
          </select>
        </p>
        <p className="muted">
          正确须满分、错误须 0 分、部分正确在两者之间；只改结论与总分，逐维分留在原判分上。提交后以“需要改判”结案，
          改判后的判分由学习服务写出。
        </p>
        <button type="submit">改判并结案</button>
      </ActionForm>
    </section>
  );
}

/** 改判表单放在作答原文面板里（看过原文才显示）；原判分已被取代、含学生申诉或原因码读不到时给说明，不给表单 */
function regradeSlot(t: QueueTask, reasons: RegradeReason[] | null) {
  if (t.source_kind !== 'grade_result') return null;
  if (t.reasons.includes('student_appeal')) return <p className="muted" data-testid="regrade-blocked">含学生申诉的任务不能改判（申诉另行处理）。</p>;
  if (t.source.superseded) return <p className="muted" data-testid="regrade-blocked">原判分已被新判分取代，不能改判。</p>;
  if (reasons === null) return <p className="review-result error" data-testid="regrade-blocked">改判原因码读取失败（可能还没开通改判），请刷新或联系技术负责人</p>;
  return <RegradeForm t={t} g={t.source} reasons={reasons} />;
}

function Actions({ t, codes, reasons }: { t: QueueTask; codes: ResolutionCode[] | null; reasons: RegradeReason[] | null }) {
  if (t.status === 'resolved') {
    const label = codes?.find((c) => c.code === t.resolution_code)?.label;
    return (
      <>
        <p data-testid="resolved-note">
          已结案：{label ?? t.resolution_code}（<code>{t.resolution_code}</code>）· {formatTime(t.resolved_at)} ·
          {t.resolved_by_me ? ' 由我结案' : ' 由他人结案'}
        </p>
        {t.source_kind === 'grade_result' && t.regrade ? <RegradeRecord r={t.regrade} reasons={reasons} /> : null}
      </>
    );
  }
  if (!t.assigned) {
    return (
      <ActionForm action={takeTaskAction} labels={QUEUE_RESULT_LABEL} testId="take">
        <input type="hidden" name="task" value={t.id} />
        <button type="submit">领取</button>
      </ActionForm>
    );
  }
  if (!t.assigned_to_me) {
    return <p data-testid="assigned-other">这条任务已被他人领取（{formatTime(t.assigned_at)}），只有领取人能放回或结案。</p>;
  }
  // “需要改判”不在普通结案里：判分任务经改判表单（0066 起库里也拒绝普通结案写这个码）
  const applicable = (codes ?? []).filter((c) => c.applies_to.includes(t.source_kind) && c.code !== REGRADE_RESOLUTION_CODE);
  return (
    <>
      <ActionForm action={resolveTaskAction} labels={QUEUE_RESULT_LABEL} testId="resolve">
        <input type="hidden" name="task" value={t.id} />
        <p>
          <label htmlFor="resolution-code">结案码</label>{' '}
          <select id="resolution-code" name="resolution_code" defaultValue="" required>
            <option value="" disabled>请选择</option>
            {applicable.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
          </select>
        </p>
        <p className="muted">
          结案只记结案码，不改分、不改掌握、不改判断。{t.source_kind === 'grade_result'
            ? '需要改判时先查看作答原文，再用作答原文下方的改判表单。' : ''}
        </p>
        <button type="submit">结案</button>
      </ActionForm>
      {codes === null ? <p className="review-result error">结案码读取失败，请刷新</p> : null}
      <ActionForm action={releaseTaskAction} labels={QUEUE_RESULT_LABEL} testId="release">
        <input type="hidden" name="task" value={t.id} />
        <button type="submit">放回</button>
      </ActionForm>
    </>
  );
}

export default async function QueueTaskPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const staff = await currentSession();
  if (!staff) redirect('/review/login');
  if (!isTaskId(id)) notFound();
  const [r, rc, rr] = await Promise.all([queueTask(staff, id), resolutionCodes(staff), regradeReasons(staff)]);
  if (!r.ok && r.problem.status === 401) redirect('/review/login');
  if (!r.ok) {
    if (r.problem.status === 404 || r.problem.status === 422) notFound();
    return <main><h1>复核任务</h1><p className="review-result error">读取失败（{r.problem.code}）</p></main>;
  }
  const t = r.value;
  const codes = rc.ok ? rc.value.items : null;
  const reasons = rr.ok ? rr.value.items : null;
  const subjectName = SUBJECTS.find((s) => s.code === t.subject)?.name ?? t.subject;
  return (
    <main>
      <h1>复核任务（{QUEUE_STATUS_LABEL[t.status] ?? t.status}）</h1>
      <section aria-labelledby="h-task" data-testid="task" data-status={t.status} data-assigned-to-me={String(t.assigned_to_me)}>
        <h2 id="h-task">任务</h2>
        <ul>
          <li>学科 {subjectName} · 学生指针 <code data-testid="student-ref">{t.student_ref}</code></li>
          <li>类型 {SOURCE_KIND_LABEL[t.source_kind] ?? t.source_kind} · 对象 <code>{t.source_id}</code></li>
          <li>原因：{t.reasons.map(reasonLabel).join('、')}</li>
          <li>状态 <span data-testid="task-status">{QUEUE_STATUS_LABEL[t.status] ?? t.status}</span>
            {t.status !== 'resolved' ? <> · <span data-testid="assignment">{assignmentLabel(t)}</span></> : null}
            {' '}· 创建于 {formatTime(t.created_at)}{t.assigned_at ? ` · 领取于 ${formatTime(t.assigned_at)}` : ''}</li>
        </ul>
      </section>
      {t.source_kind === 'grade_result' ? <GradeView g={t.source} />
        : t.source_kind === 'claim' ? <ClaimView c={t.source} />
        : t.source_kind === 'diagnosis_step' ? <DiagnosisStepView d={t.source} />
        : <p className="muted">来源对象暂无可显示的结构化内容</p>}
      {/* 作答原文（specs/review-answer-view）：本人已领取、尚未结案的判分任务才有按钮，点了才取，库里每次记审计 */}
      {canViewAnswer(t) ? <AnswerPanel task={t.id}>{regradeSlot(t, reasons)}</AnswerPanel> : null}
      <section aria-labelledby="h-actions">
        <h2 id="h-actions">处理</h2>
        <Actions t={t} codes={codes} reasons={reasons} />
      </section>
      <p><a href={`/review/queue?subject=${t.subject}`}>返回复核队列</a></p>
    </main>
  );
}
