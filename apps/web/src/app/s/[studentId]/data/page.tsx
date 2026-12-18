// 学生本人的“我的数据”页（B16 本人入口 PR 3；开关 self_data_rights，关时 404、不发请求；不满 14 周岁 404）。实现在 src/trust/SelfDataPage.tsx。
import { SelfDataPage } from '../../../../trust/SelfDataPage.tsx';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ studentId: string }> }) {
  const { studentId } = await params;
  return <SelfDataPage studentId={studentId} />;
}
