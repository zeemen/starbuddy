// 考试记录删除后通知洞察服务（specs/sie-guardian-item-deletion 第九节第 1 条“立即通知加定时兜底”）：
//   - 接口 services/insight/openapi/exam-record-deleted-internal.v0.yaml：caller = bff，带 actor = 当前账号（学生本人或家长），
//     洞察服务在库内再核（0044 insight.verify_actor），然后撤回以已删记录为对象的考试判断、把事实指向它的“数据有误”异议结案；
//   - 请求体不带记录 ID（洞察服务按学生扫“对象已不存在”的判断与异议，重复调用幂等）；
//   - 通知失败不影响删除的结果：删除已在库里提交，洞察服务每天的到期扫描（insight.jobs sweep 的 deleted_exams）兜底同一件事；
//   - 不计量，不记响应内容；超时、断连、非 200 一律当作失败，只回真假。
import { readCapped } from '../trust/report.ts';

export interface ExamDeletedClient {
  /** 通知成功（200 且形状对）回 true；其余一律 false（调用方不据此改变给用户的回答） */
  notify(studentRef: string, role: 'student' | 'guardian', actorRef: string): Promise<boolean>;
}

export interface HttpExamDeletedOptions { baseUrl: string; token: string; timeoutMs?: number; fetchImpl?: typeof fetch }
/** 通知的时限：删除请求要等它回来（用户随后刷新时判断已撤回），所以要短；超时由每天的扫描兜底 */
export const NOTIFY_TIMEOUT_MS = 3_000;
const MAX_BYTES = 1_024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const COUNT = (v: unknown): boolean => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

export function httpExamDeletedClient(opts: HttpExamDeletedOptions): ExamDeletedClient {
  const doFetch = opts.fetchImpl ?? fetch;
  const url = `${opts.baseUrl.replace(/\/$/, '')}/internal/v1/exam-record/deleted`;
  return {
    async notify(studentRef, role, actorRef) {
      if (!UUID.test(studentRef) || !UUID.test(actorRef) || (role !== 'student' && role !== 'guardian')) return false;
      try {
        const res = await doFetch(url, {
          method: 'POST',
          headers: { authorization: `Bearer ${opts.token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ student_id: studentRef, actor: { role, actor_ref: actorRef } }),
          signal: AbortSignal.timeout(opts.timeoutMs ?? NOTIFY_TIMEOUT_MS),
          redirect: 'error',
        });
        const raw = await readCapped(res, MAX_BYTES);
        if (raw === null || res.status !== 200) return false;
        const body = JSON.parse(raw) as Record<string, unknown> | null;
        return body !== null && typeof body === 'object' && COUNT(body['withdrawn']) && COUNT(body['settled']);
      } catch {
        return false;  // 超时、断连、非 JSON：不记消息（可能带出数据）
      }
    },
  };
}
