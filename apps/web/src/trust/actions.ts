'use server';
// 信任界面（冲刺 5-H）的写操作：提出与撤回异议、录入考试安排与成绩、家长导出与删除（申请、二次确认、撤回）、
// 满 14 周岁学生本人的导出与删除（B16 本人入口，开关 self_data_rights）。
// 每个操作先过前端开关（关时直接按“没有找到”返回，不发请求），再做双重提交核对（表单 CSRF = cookie，actionSession），
// 然后连同浏览器的 Origin 转交 BFF；授权在 BFF 与数据库。结果只回编码，页面按 copy.ts 的占位显示。
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { FormResult } from '../auth/ResultForm.tsx';
import { actionSession } from '../lib/session.ts';
import {
  cancelErasure, cancelOwnErasure, confirmErasure, confirmOwnErasure, createExport, createOwnExport, deleteExamRecord, fetchExamScopeOptions,
  raiseDispute, requestErasure, requestOwnErasure, submitExamPlan, submitExamScore, withdrawDispute,
} from '../lib/trust-api.ts';
import { trustEnabled, type TrustFeature } from '../shell/features.ts';
import { CONFIRM_TOKEN, DISPUTE_KINDS, expandScope, IDEMPOTENCY_KEY, NEXT_STEPS, parseExamPlan, parseScore, pickScopeOptions, UUID, verifyByDay } from './view.ts';

const text = (f: FormData, k: string): string => (typeof f.get(k) === 'string' ? (f.get(k) as string).trim() : '');
/** 页面所在的一侧（只有两个固定取值，决定成功后回到哪里；不做开放跳转） */
const base = (f: FormData, student: string): string => (text(f, 'side') === 'family' ? `/family/${student}` : `/s/${student}`);

function fail(code: string): FormResult {
  if (code === 'UNAUTHENTICATED') redirect('/login');
  return { code };
}

async function begin(feature: TrustFeature, f: FormData): Promise<{ s: NonNullable<Awaited<ReturnType<typeof actionSession>>>; student: string } | FormResult> {
  if (!trustEnabled(feature)) return { code: 'NOT_FOUND' };
  const s = await actionSession(f.get('csrf'));
  if (!s) return { code: 'CSRF' };
  const student = text(f, 'student');
  if (!UUID.test(student)) return { code: 'NOT_FOUND' };
  return { s, student };
}

// ---------------------------------------------------------------- 异议

export async function raiseDisputeAction(_: FormResult | null, f: FormData): Promise<FormResult> {
  const b = await begin('dispute', f);
  if ('code' in b) return b;
  const claim = text(f, 'claim');
  const kind = text(f, 'kind');
  const key = text(f, 'idempotency_key');
  if (!UUID.test(claim) || !(DISPUTE_KINDS as readonly string[]).includes(kind) || !IDEMPOTENCY_KEY.test(key)) return { code: 'INVALID' };
  const r = await raiseDispute(b.s, b.student, claim, kind, key);
  if (!r.ok) return fail(r.code);
  revalidatePath(`${base(f, b.student)}/disputes`);
  // 只回下一步的编码（页面映射成占位文案）与验证截止日期（只在安排验证题时有）；契约外的编码按出错处理
  if (!(NEXT_STEPS as readonly string[]).includes(r.value.next_step)) return { code: 'INTERNAL' };
  const date = verifyByDay(r.value.next_step, r.value.verify_by);
  return date ? { code: r.value.next_step, date } : { code: r.value.next_step };
}

/** 撤回自己提出的异议（sie-deletion-generation 3c）：只回“已撤回”或错误码；成功后刷新异议列表 */
export async function withdrawDisputeAction(_: FormResult | null, f: FormData): Promise<FormResult> {
  const b = await begin('dispute', f);
  if ('code' in b) return b;
  const dispute = text(f, 'dispute');
  const key = text(f, 'idempotency_key');
  if (!UUID.test(dispute)) return { code: 'NOT_FOUND' };
  if (!IDEMPOTENCY_KEY.test(key)) return { code: 'INVALID' };
  const r = await withdrawDispute(b.s, b.student, dispute, key);
  if (!r.ok) return fail(r.code);
  revalidatePath(`${base(f, b.student)}/disputes`);
  return { code: r.value.status === 'withdrawn' && r.value.dispute_id === dispute ? 'withdrawn' : 'INTERNAL' };
}

// ---------------------------------------------------------------- 考试

export async function examPlanAction(_: FormResult | null, f: FormData): Promise<FormResult> {
  const b = await begin('reconcile', f);
  if ('code' in b) return b;
  const parsed = parseExamPlan(f);
  if (!parsed) return { code: 'INVALID' };
  // “整个主题”在服务端展开：按 BFF 当前给的可选项（与页面同一来源）展开、去重、核对上限；库函数再核一次节点在已发布地图里（0077）
  const o = await fetchExamScopeOptions(b.s, b.student, parsed.plan.subject);
  if (!o.ok) return fail(o.code);
  const opts = pickScopeOptions(o.value);
  if (!opts) return { code: 'INTERNAL' };
  const scope = expandScope(opts, parsed.picks);
  if (!scope.ok) return { code: scope.code };
  const r = await submitExamPlan(b.s, b.student, { ...parsed.plan, scope_node_ids: scope.nodes });
  if (!r.ok) return fail(r.code);
  if (!UUID.test(r.value.exam_id)) return { code: 'INTERNAL' };
  redirect(`${base(f, b.student)}/exams/${r.value.exam_id}`);
}

export async function examScoreAction(_: FormResult | null, f: FormData): Promise<FormResult> {
  const b = await begin('reconcile', f);
  if ('code' in b) return b;
  const exam = text(f, 'exam');
  const score = parseScore(f.get('raw_score'));
  if (!UUID.test(exam)) return { code: 'NOT_FOUND' };
  if (score === null) return { code: 'INVALID' };
  const r = await submitExamScore(b.s, b.student, exam, score);
  if (!r.ok) return fail(r.code);
  revalidatePath(`${base(f, b.student)}/exams/${exam}`);
  return { code: 'saved' };
}

/** 删除这场考试安排（迁移 0072）：只能删本人录的（别人录的或已删过 NOT_FOUND）；删完回到录入页。
 *  预测与对账随之删除，以它为对象的判断由洞察服务撤回（BFF 删后通知，失败时每天扫描兜底） */
export async function examDeleteAction(_: FormResult | null, f: FormData): Promise<FormResult> {
  const b = await begin('reconcile', f);
  if ('code' in b) return b;
  const exam = text(f, 'exam');
  if (!UUID.test(exam)) return { code: 'NOT_FOUND' };
  const r = await deleteExamRecord(b.s, b.student, exam);
  if (!r.ok) return fail(r.code);
  redirect(`${base(f, b.student)}/exams`);
}

// ---------------------------------------------------------------- 家长数据权利（只给家长；BFF 对学生会话 403）

export interface ExportResult extends FormResult { job?: string; ref?: string }

export async function exportAction(_: ExportResult | null, f: FormData): Promise<ExportResult> {
  const b = await begin('data_rights', f);
  if ('code' in b) return b;
  const r = await createExport(b.s, b.student);
  if (!r.ok) return fail(r.code);
  // 一次性下载凭据只交给本页的下载表单（页面 no-store）；兑换时 BFF 再核对凭据、任务、学生、发起账号与绑定
  return exportResult(r.value);
}

export interface ErasureResult extends FormResult { request?: string; token?: string }

export async function erasureRequestAction(_: ErasureResult | null, f: FormData): Promise<ErasureResult> {
  const b = await begin('data_rights', f);
  if ('code' in b) return b;
  const r = await requestErasure(b.s, b.student);
  if (!r.ok) return fail(r.code);
  revalidatePath(`/family/${b.student}/data`);
  if (!UUID.test(r.value.request_id) || !CONFIRM_TOKEN.test(r.value.confirm_token)) return { code: 'INTERNAL' };
  return { code: 'requested', request: r.value.request_id, token: r.value.confirm_token };
}

export async function erasureConfirmAction(_: ErasureResult | null, f: FormData): Promise<ErasureResult> {
  const b = await begin('data_rights', f);
  if ('code' in b) return b;
  const request = text(f, 'request');
  const token = text(f, 'confirm_token');
  // 二次确认：必须勾选“已了解”（浏览器端 required 之外服务端再核一次）
  if (!UUID.test(request) || !CONFIRM_TOKEN.test(token) || text(f, 'understood') !== 'yes') return { code: 'INVALID' };
  const r = await confirmErasure(b.s, b.student, request, token);
  if (!r.ok) return fail(r.code);
  revalidatePath(`/family/${b.student}/data`);
  return { code: 'confirmed' };
}

export async function erasureCancelAction(_: FormResult | null, f: FormData): Promise<FormResult> {
  const b = await begin('data_rights', f);
  if ('code' in b) return b;
  const request = text(f, 'request');
  if (!UUID.test(request)) return { code: 'NOT_FOUND' };
  const r = await cancelErasure(b.s, b.student, request);
  if (!r.ok) return fail(r.code);
  revalidatePath(`/family/${b.student}/data`);
  return { code: 'cancelled' };
}

// ---------------------------------------------------------------- 学生本人的数据权利（开关 self_data_rights；B16 本人入口 PR 3）
// 表单里的 student 只用来刷新本页（/s/{student}/data）：BFF 的本人路由不收学生 ID，只从会话认本人（满 14 周岁、学生会话；
// 家长会话、不满 14 周岁、别的学生一律 404）。返回值与家长那一组同一个形状，面板共用。

/** BFF 给的凭据形状不对一律按出错处理（与家长那一组同一口径） */
const exportResult = (v: { export_job_id: string; download_ref: string }): ExportResult =>
  !UUID.test(v.export_job_id) || !/^dl_[0-9a-f]{64}$/.test(v.download_ref) ? { code: 'INTERNAL' } : { code: 'ready', job: v.export_job_id, ref: v.download_ref };

export async function selfExportAction(_: ExportResult | null, f: FormData): Promise<ExportResult> {
  const b = await begin('self_data_rights', f);
  if ('code' in b) return b;
  const r = await createOwnExport(b.s);
  if (!r.ok) return fail(r.code);
  return exportResult(r.value);
}

export async function selfErasureRequestAction(_: ErasureResult | null, f: FormData): Promise<ErasureResult> {
  const b = await begin('self_data_rights', f);
  if ('code' in b) return b;
  const r = await requestOwnErasure(b.s);
  if (!r.ok) return fail(r.code);
  revalidatePath(`/s/${b.student}/data`);
  if (!UUID.test(r.value.request_id) || !CONFIRM_TOKEN.test(r.value.confirm_token)) return { code: 'INTERNAL' };
  return { code: 'requested', request: r.value.request_id, token: r.value.confirm_token };
}

export async function selfErasureConfirmAction(_: ErasureResult | null, f: FormData): Promise<ErasureResult> {
  const b = await begin('self_data_rights', f);
  if ('code' in b) return b;
  const request = text(f, 'request');
  const token = text(f, 'confirm_token');
  if (!UUID.test(request) || !CONFIRM_TOKEN.test(token) || text(f, 'understood') !== 'yes') return { code: 'INVALID' };
  const r = await confirmOwnErasure(b.s, request, token);
  if (!r.ok) return fail(r.code);
  revalidatePath(`/s/${b.student}/data`);
  return { code: 'confirmed' };
}

export async function selfErasureCancelAction(_: FormResult | null, f: FormData): Promise<FormResult> {
  const b = await begin('self_data_rights', f);
  if ('code' in b) return b;
  const request = text(f, 'request');
  if (!UUID.test(request)) return { code: 'NOT_FOUND' };
  const r = await cancelOwnErasure(b.s, request);
  if (!r.ok) return fail(r.code);
  revalidatePath(`/s/${b.student}/data`);
  return { code: 'cancelled' };
}
