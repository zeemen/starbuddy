// 讲评课草稿预览页（specs/lesson-preview-dev）：读本机草稿，用正式页面的播放组件逐步播放、试预制答疑。
// 开发页（文件名 page.dev.tsx）：只在开发、测试构建里存在（构建期常量，next.config.ts）；运行时再核对环境与本机 Host，否则 404。
// 不读会话、不连 BFF、不接 teach、不计量、不落库。
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { devRuntimeAllowed } from '../../../lib/dev-pages.ts';
import { LessonPreview } from '../../../lesson/LessonPreview.tsx';

export const dynamic = 'force-dynamic';

export default async function LessonPreviewPage() {
  if (!devRuntimeAllowed((await headers()).get('host'))) notFound();
  return (
    <main data-lesson-preview-page>
      <h1>讲评课草稿预览</h1>
      <p><span className="watermark">预览 · 本机草稿 · 不计量</span></p>
      <LessonPreview />
    </main>
  );
}
