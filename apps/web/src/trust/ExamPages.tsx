// 考试录入与对账卡（冲刺 5-H 设计要点 3）：学生本人或已绑定家长录入考试安排（范围节点、日期、满分）与成绩（各录各的，规则 6）；
// 考试页显示已冻结的预测区间（80%；学生只看区间，家长另附置信度说明）与对账卡。
// 判断先于展示（规则 11）：预测区间与对账卡的结构部分（区间内外、偏差节点、偏差方向、平台调整）都挂在预测所引的判断上
// （外层 data-claim-id），对账卡的句子每句带自己的 claim_id；前端在 view.ts 再断言一次，无 ID 的句子不渲染，
// 对账卡所依据的预测对不上时整张卡不显示。偏差方向只显示四个编码之一对应的中性短语，不评价学生。
// 冻结后的预测只读（本页没有任何改预测的入口）。BFF 的预测与对账卡读取通道缺省 503：显示“暂时无法获取”。
// 考试安排没有列表接口（BFF 只返回新建的 ID）：录入后直接进这场考试的页面；以前录入的安排在建档页“已录的考试”里能看到与删除（迁移 0073）。
// 考试页底部可删除这场安排（迁移 0072，只能删本人录的，走建档的删除路由）。
// 考试页列出这场安排的范围（迁移 0078，specs/sie-exam-scope PR 3b）：只显示知识点名称，不显示编号；不在当前地图里的显示“已调整”。
// 范围是录入人录的记录，不是关于学生的陈述；可见范围同建档视图（学生只见自己录的），看不到时整栏不显示、也不说是谁录的。
import { notFound, redirect } from 'next/navigation';
import { ResultForm } from '../auth/ResultForm.tsx';
import { fetchExamScope, fetchExamScopeOptions, fetchPrediction, fetchReconciliation } from '../lib/trust-api.ts';
import {
  ADJUSTMENT, CONFIDENCE_BAND, DEVIATION_DIRECTION, EXAM, EXAM_DELETE_RESULT, EXAM_RESULT, EXAM_SUBJECT, EXAM_TYPE, PREDICTION, RECONCILE, TRUST,
} from '../shell/copy.ts';
import { requireGuardian, requireOwnStudent, requireTrust } from '../shell/guard.ts';
import { examDeleteAction, examPlanAction, examScoreAction } from './actions.ts';
import { ScopePractice } from '../practice/ScopePractice.tsx';
import { sideBase } from './links.tsx';
import {
  defaultFullScore, DEVIATION_DIRECTIONS, EXAM_SUBJECTS, EXAM_TYPES, pickExamScope, pickExamScopeNodes, pickPrediction, pickReconciliation, pickScopeOptions, UUID,
  type Audience, type ExamScopeView, type PredictionView, type ReconcileView, type ScopeOptions,
} from './view.ts';

const side = (a: Audience): string => (a === 'student' ? 's' : 'family');
const todayShanghai = (): string => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);

async function who(studentId: string, audience: Audience) {
  if (audience === 'student') return { ps: await requireOwnStudent(studentId), grade: null };
  const ps = await requireGuardian(studentId);
  return { ps, grade: ps.grade };
}

/** 录考试安排。学科先选（GET 表单 ?subject=，不依赖 JS），再按该科已发布地图的 领域 → 主题 → 知识点 勾范围（specs/sie-exam-scope）。
 *  只列在读且有已发布地图的学科；该科没有已发布地图（或没在读）时提示并不给提交按钮。“整个主题”由服务端动作展开 */
export async function ExamPlanPage({ studentId, audience, subject: asked }: { studentId: string; audience: Audience; subject?: string }) {
  requireTrust('reconcile');
  const { ps, grade } = await who(studentId, audience);
  const base = sideBase(audience, studentId);
  const wanted = typeof asked === 'string' && (EXAM_SUBJECTS as readonly string[]).includes(asked) ? asked : 'aya';
  let r = await fetchExamScopeOptions(ps.session, studentId, wanted);
  if (!r.ok && r.status === 401) redirect('/login');
  if (!r.ok && r.status === 404) notFound();
  let opts = r.ok ? pickScopeOptions(r.value) : null;
  // 没指定学科、缺省的数学又不可选时，换成第一个可选的学科
  if (asked === undefined && opts && opts.map_version === null && opts.subjects.length > 0) {
    r = await fetchExamScopeOptions(ps.session, studentId, opts.subjects[0]!);
    opts = r.ok ? pickScopeOptions(r.value) : null;
  }
  const subject = opts?.subject ?? wanted;
  const choices = opts ? EXAM_SUBJECTS.filter((x) => opts.subjects.includes(x)) : [];
  return (
    <main data-testid="exam-plan-page" data-trust-root="exam-plan">
      <p><a href={audience === 'student' ? `${base}/today` : base}>{TRUST.back}</a></p>
      <h1>{EXAM.heading}</h1>
      <h2 id="plan-heading">{EXAM.planHeading}</h2>
      {choices.length > 1 ? (
        <form method="get" className="shell-form" data-testid="exam-subject-form">
          <label htmlFor="exam-subject-pick">{EXAM.subject}</label>
          <select id="exam-subject-pick" name="subject" defaultValue={subject}>
            {choices.map((x) => <option key={x} value={x}>{EXAM_SUBJECT[x]}</option>)}
          </select>
          <button type="submit">{EXAM.switchSubject}</button>
        </form>
      ) : null}
      {!opts ? <p className="muted" data-unavailable="scope-options">{TRUST.unavailable}</p>
        : opts.map_version === null ? <p className="muted" data-testid="exam-no-map">{EXAM.noMap}</p> : (
        <ResultForm action={examPlanAction} labels={EXAM_RESULT} testId="exam-plan-form" className="shell-form">
          <input type="hidden" name="student" value={studentId} />
          <input type="hidden" name="side" value={side(audience)} />
          <input type="hidden" name="csrf" value={ps.session.csrf} />
          <input type="hidden" name="subject" value={subject} />
          <p>{EXAM.subject}{' '}<span data-value="subject">{EXAM_SUBJECT[subject]}</span></p>
          <label htmlFor="exam-type">{EXAM.type}</label>
          <select id="exam-type" name="exam_type" defaultValue="monthly">
            {EXAM_TYPES.map((t) => <option key={t} value={t}>{EXAM_TYPE[t]}</option>)}
          </select>
          <label htmlFor="exam-date">{EXAM.date}</label>
          <input id="exam-date" name="exam_date" type="date" min={todayShanghai()} required />
          <label htmlFor="exam-full">{EXAM.fullScore}</label>
          <input id="exam-full" name="full_score" inputMode="numeric" defaultValue={String(defaultFullScore(grade))} required aria-describedby="exam-full-hint" />
          <span id="exam-full-hint" className="muted">{EXAM.fullScoreHint}</span>
          <ScopePicker opts={opts} />
          <button type="submit">{EXAM.submitPlan}</button>
        </ResultForm>
      )}
    </main>
  );
}

/** 范围勾选：每个领域、主题可折叠（details，不依赖 JS）；每个主题有“整个主题”（scope_topic），单个知识点是 scope_node。
 *  名称是公共知识层的值（不是关于学生的陈述），放在 data-value 里 */
function ScopePicker({ opts }: { opts: ScopeOptions }) {
  return (
    <fieldset data-testid="exam-scope" aria-describedby="exam-scope-hint">
      <legend>{EXAM.scope}</legend>
      <p id="exam-scope-hint" className="muted">{EXAM.scopeHint}</p>
      {opts.domains.map((d) => (
        <details key={d.id} data-scope-domain={d.id}>
          <summary><span data-value="domain">{d.name}</span></summary>
          {d.topics.map((t) => (
            <details key={t.id} data-scope-topic={t.id}>
              <summary><span data-value="topic">{t.name}</span></summary>
              <ul className="shell-list">
                <li>
                  <input type="checkbox" id={`scope-t-${t.id}`} name="scope_topic" value={t.id} />{' '}
                  <label htmlFor={`scope-t-${t.id}`}>{EXAM.wholeTopic}</label>
                </li>
                {t.nodes.map((n) => (
                  <li key={n.id}>
                    <input type="checkbox" id={`scope-n-${n.id}`} name="scope_node" value={n.id} />{' '}
                    <label htmlFor={`scope-n-${n.id}`}><span data-value="node">{n.name}</span></label>
                  </li>
                ))}
              </ul>
            </details>
          ))}
        </details>
      ))}
    </fieldset>
  );
}

export async function ExamPage({ studentId, examId, audience }: { studentId: string; examId: string; audience: Audience }) {
  requireTrust('reconcile');
  if (!UUID.test(examId)) notFound();
  const { ps } = await who(studentId, audience);
  const [pr, rr, sr] = await Promise.all([fetchPrediction(ps.session, studentId, examId), fetchReconciliation(ps.session, studentId, examId),
                                          fetchExamScope(ps.session, studentId, examId)]);
  for (const r of [pr, rr, sr]) if (!r.ok && r.status === 401) redirect('/login');
  // 范围的 404 不整页 404（BFF 先于前端回滚、还没有这条路由时只这一栏显示“暂时无法获取”）；学生不可读时预测、对账卡同样 404
  for (const r of [pr, rr]) if (!r.ok && r.status === 404) notFound();
  const prediction = pr.ok ? pickPrediction(pr.value) : null;
  const picked = rr.ok ? pickReconciliation(rr.value, prediction) : null;
  const scope = sr.ok ? pickExamScope(sr.value) : null;
  // 范围里的再练条目只给学生本人看（specs/exam-scope-practice）：家长没有再练入口
  const practiceScope = audience === 'student' && sr.ok ? pickExamScopeNodes(sr.value) : null;
  const base = sideBase(audience, studentId);
  return (
    <main data-testid="exam-page" data-trust-root="exam">
      <p><a href={`${base}/exams`}>{EXAM.toPlan}</a></p>
      <h1>{EXAM.heading}</h1>

      {!sr.ok ? (
        <section aria-labelledby="exam-scope-heading" data-testid="exam-scope-view">
          <h2 id="exam-scope-heading">{EXAM.scopeHeading}</h2>
          <p className="muted" data-unavailable="exam-scope">{TRUST.unavailable}</p>
        </section>
      ) : scope ? <ScopeList scope={scope} /> : null}
      {practiceScope ? <ScopePractice session={ps.session} studentId={studentId} scope={practiceScope} /> : null}

      <section aria-labelledby="score-heading">
        <h2 id="score-heading">{EXAM.scoreHeading}</h2>
        <ResultForm action={examScoreAction} labels={EXAM_RESULT} testId="exam-score-form" className="shell-form">
          <input type="hidden" name="student" value={studentId} />
          <input type="hidden" name="exam" value={examId} />
          <input type="hidden" name="side" value={side(audience)} />
          <input type="hidden" name="csrf" value={ps.session.csrf} />
          <label htmlFor="exam-raw">{EXAM.rawScore}</label>
          <input id="exam-raw" name="raw_score" inputMode="decimal" required />
          <button type="submit">{EXAM.submitScore}</button>
        </ResultForm>
      </section>

      <section aria-labelledby="prediction-heading" data-testid="prediction">
        <h2 id="prediction-heading">{PREDICTION.heading}</h2>
        {!pr.ok ? <p className="muted" data-unavailable="prediction">{TRUST.unavailable}</p>
          : prediction ? <Prediction p={prediction} audience={audience} /> : <p className="muted">{PREDICTION.none}</p>}
      </section>

      <section aria-labelledby="reconcile-heading" data-testid="reconciliation">
        <h2 id="reconcile-heading">{RECONCILE.heading}</h2>
        {!rr.ok || !pr.ok ? <p className="muted" data-unavailable="reconciliation">{TRUST.unavailable}</p>
          : picked && prediction ? <ReconcileCard card={picked.card} predictionClaim={prediction.claim_id} audience={audience} />
            : <p className="muted">{RECONCILE.none}</p>}
      </section>

      <section aria-labelledby="delete-heading" data-testid="exam-delete">
        <h2 id="delete-heading">{EXAM.deleteHeading}</h2>
        <p className="muted">{EXAM.deleteNote}</p>
        <ResultForm action={examDeleteAction} labels={EXAM_DELETE_RESULT} testId="exam-delete-form" className="shell-form">
          <input type="hidden" name="student" value={studentId} />
          <input type="hidden" name="exam" value={examId} />
          <input type="hidden" name="side" value={side(audience)} />
          <input type="hidden" name="csrf" value={ps.session.csrf} />
          <button type="submit">{EXAM.submitDelete}</button>
        </ResultForm>
      </section>
    </main>
  );
}

/** 这场考试的范围：名称挂在 data-value 上（公共层名称，不是关于学生的陈述）；不在当前地图里的显示“已调整”，不显示编号 */
function ScopeList({ scope }: { scope: ExamScopeView }) {
  return (
    <section aria-labelledby="exam-scope-heading" data-testid="exam-scope-view">
      <h2 id="exam-scope-heading">{EXAM.scopeHeading}</h2>
      <ul className="shell-list">
        {scope.nodes.map((n, i) => (
          <li key={i}>{n.name !== null ? <span data-value="node">{n.name}</span> : <span className="muted" data-adjusted="true">{EXAM.scopeAdjusted}</span>}</li>
        ))}
      </ul>
    </section>
  );
}

function Prediction({ p, audience }: { p: PredictionView; audience: Audience }) {
  return (
    <div data-claim-id={p.claim_id} data-frozen={p.frozen ? 'true' : 'false'}>
      <p>
        <span>{PREDICTION.interval}</span>{' '}
        <span data-value="low">{p.low}</span>{' '}<span>{PREDICTION.to}</span>{' '}<span data-value="high">{p.high}</span>
      </p>
      <p className="muted">{p.frozen ? PREDICTION.frozen : PREDICTION.notFrozen}</p>
      {audience === 'guardian' ? <p className="muted confidence"><span>{PREDICTION.levelNote}</span>{' '}<span data-value="level">{Math.round(p.interval_level * 100)}%</span></p> : null}
    </div>
  );
}

/** 对账卡：结构部分挂在预测所引的判断上；句子只渲染带 claim_id 的（view.ts 已过滤，这里再挡一次） */
function ReconcileCard({ card, predictionClaim, audience }: { card: ReconcileView; predictionClaim: string; audience: Audience }) {
  return (
    <div className="reconcile-card" data-claim-id={predictionClaim} data-within={card.within_interval ? 'true' : 'false'} data-testid="reconcile-card">
      <p><span>{RECONCILE.actual}</span>{' '}<span data-value="score">{card.actual_score}</span></p>
      <p>{card.within_interval ? RECONCILE.within : RECONCILE.outside}</p>
      {card.deviation_nodes.length > 0 ? (
        <>
          <h3>{RECONCILE.nodes}</h3>
          <ul className="shell-list">{card.deviation_nodes.map((n) => <li key={n}><span data-value="node">{n}</span></li>)}</ul>
        </>
      ) : null}
      {card.deviation_directions.length > 0 ? (
        <>
          <h3>{RECONCILE.directions}</h3>
          <ul className="shell-list" data-testid="directions">
            {card.deviation_directions.map((d) => <li key={d} data-direction-index={DEVIATION_DIRECTIONS.indexOf(d) + 1}>{DEVIATION_DIRECTION[d]}</li>)}
          </ul>
        </>
      ) : null}
      {card.adjustments.length > 0 ? (
        <>
          <h3>{RECONCILE.adjustments}</h3>
          <ul className="shell-list">{card.adjustments.map((a) => <li key={a}>{ADJUSTMENT[a]}</li>)}</ul>
        </>
      ) : null}
      {card.statements.length > 0 ? (
        <>
          <h3>{RECONCILE.statements}</h3>
          <ul className="shell-list" data-testid="reconcile-statements">
            {card.statements.map((s, i) => (s.claim_id ? (
              <li key={i}>
                <span data-claim-id={s.claim_id}>{s.text}</span>
                {audience === 'guardian' ? <>{' '}<span className="muted confidence" data-confidence={s.confidence_band}>{CONFIDENCE_BAND[s.confidence_band]}</span></> : null}
              </li>
            ) : null))}
          </ul>
        </>
      ) : null}
    </div>
  );
}
