// 学生壳的布局（spec 第 10、11、18 节）：/s/{studentId}/… 下的页面（今日、星图、科目）共用顶栏、额度与时长状态、
// 连续使用提醒、点点入口。身份只来自会话：只有学生会话、且是本人时才套壳并取状态；家长会话或没登录时不套壳、不发请求，
// 由各页自己转到登录页或家长那一侧（星图页的既有行为不变）。
import { headers } from 'next/headers';
import type { ReactNode } from 'react';
import { pageSession } from '../../../lib/session.ts';
import { fetchBalance, fetchRest } from '../../../lib/shell-api.ts';
import { fetchOwnErasures } from '../../../lib/trust-api.ts';
import { trustEnabled } from '../../../shell/features.ts';
import { isUuid } from '../../../lib/star-map.ts';
import { StudentShell } from '../../../shell/StudentShell.tsx';

export const dynamic = 'force-dynamic';

export default async function StudentLayout({ children, params }: { children: ReactNode; params: Promise<{ studentId: string }> }) {
  const { studentId } = await params;
  if (!isUuid(studentId)) return <>{children}</>;
  const ps = await pageSession();
  if (!ps || ps.me.account_kind !== 'student' || ps.me.student_id !== studentId) return <>{children}</>;
  // 本人“我的数据”入口（B16 本人入口，开关 self_data_rights）：开关关时不发这条请求；开时 BFF 的本人删除申请列表 200 才出现入口
  // （不满 14 周岁、出生年月为空一律 404）。前端不推断年龄
  const [balance, rest, own] = await Promise.all([
    fetchBalance(ps.session, studentId), fetchRest(ps.session, studentId),
    trustEnabled('self_data_rights') ? fetchOwnErasures(ps.session) : Promise.resolve(null),
  ]);
  const path = (await headers()).get('x-sb-path') ?? '';
  return (
    <StudentShell studentId={studentId} csrf={ps.session.csrf} balance={balance.ok ? balance.value : null} rest={rest.ok ? rest.value : null}
                  path={path} selfData={own?.ok === true}>
      {children}
    </StudentShell>
  );
}
