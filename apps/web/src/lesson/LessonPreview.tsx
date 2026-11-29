'use client';
// 讲评课草稿预览（specs/lesson-preview-dev）的客户端部分：选本机草稿文件 → 逐节列出能不能播放 → 选一节用正式页面的播放组件播放。
// 只给开发页 /dev/lesson-preview 用（生产构建里没有）。草稿只在页面内存里：不上传、不写浏览器存储，刷新就没了。
// 播放组件拿到的是本机来源（src/lesson/preview.ts）：不连 BFF、不计量；字幕、讲解权与提问菜单与学生看到的是同一个组件。
import { useState, type ChangeEvent } from 'react';
import { LessonPlayer } from './LessonPlayer.tsx';
import { parsePreviewDraft, PREVIEW_MAX_BYTES, previewSource, type PreviewDraft } from './preview.ts';

const DRAFT_ERROR: Record<Extract<PreviewDraft, { ok: false }>['error'], string> = {
  too_large: '文件太大（上限 2 MB）',
  not_json: '不是合法的 JSON',
  format: '格式不对：应为 aya-lesson-pack/1 的讲评课草稿',
};

export function LessonPreview() {
  const [draft, setDraft] = useState<PreviewDraft | null>(null);
  const [picked, setPicked] = useState<string | null>(null);

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    setPicked(null);
    if (!f) { setDraft(null); return; }
    setDraft(f.size > PREVIEW_MAX_BYTES ? { ok: false, error: 'too_large' } : parsePreviewDraft(await f.text()));
  };
  const row = draft?.ok ? draft.lessons.find((l) => l.key === picked && l.status === 'ok') : undefined;

  return (
    <section data-lesson-preview>
      <p>
        <label>草稿文件（aya-lesson-pack/1）{' '}
          <input type="file" accept="application/json,.json" data-lesson-preview-file onChange={(e) => void onFile(e)} />
        </label>
      </p>
      <p className="muted">
        这里只查讲解与台词稿能不能播放；节点与题目、文字口径、禁语词表与人设检查以 check:lessons 与人设自检为准。
        不模拟计量、提问上限与提交前的答案守门。
      </p>
      {draft && !draft.ok ? <p role="alert" data-lesson-preview-error={draft.error}>{DRAFT_ERROR[draft.error]}</p> : null}
      {draft?.ok ? (
        <ul data-lesson-preview-list>
          {draft.lessons.map((l, i) => (
            <li key={`${i}:${l.key}`} data-lesson-preview-row={l.key} data-lesson-preview-status={l.status}>
              {l.status === 'ok' ? (
                <>
                  <button type="button" data-lesson-preview-pick={l.key} aria-pressed={picked === l.key} onClick={() => setPicked(l.key)}>
                    {l.key}
                  </button>{' '}
                  {l.title}（{l.steps} 步，答疑 {l.answers} 条）
                </>
              ) : (
                <>{l.key} 不能播放：<span data-lesson-preview-errors>{l.errors.join('；')}</span></>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {row && row.status === 'ok' ? <LessonPlayer key={picked} source={previewSource(row)} /> : null}
    </section>
  );
}
