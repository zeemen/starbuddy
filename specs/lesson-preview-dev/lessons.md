# 讲评课草稿预览页 · 实现记录

- 规格：`spec.md`（2026-11-29 用户确认，第五节五条都按默认）。一个 PR。

## 改了什么
| 位置 | 改动 |
|---|---|
| `apps/web/src/lesson/LessonPlayer.tsx` | 播放组件收两种参数：正式页面照旧传学生、学科、讲评课引用与 CSRF（缺省来源是原来的 server action）；预览传 `source`（打开、提问两个函数）。内部 `Player` 改为拿 `ask` 函数，播放、提问、兜底逻辑一行没改 |
| `apps/web/src/lesson/preview.ts`（新） | 读草稿 `parsePreviewDraft`（过大、不是 JSON、格式不对整份不收；单节用 `migrateStageDsl` / `migrateStageScript` 读入，不合格只给错误码与位置）；本机来源 `previewSource`（打开只下发字幕台词，提问按阿鸦同一规则取预制答疑） |
| `apps/web/src/lesson/LessonPreview.tsx`（新） | 选文件 → 列表 → 选一节交给播放组件 |
| `apps/web/src/app/dev/lesson-preview/page.dev.tsx`（新） | 开发页：运行时先核对环境与本机 Host，不读会话 |
| `apps/web/tests/lesson-preview.test.ts`（新） | 读草稿、打开、提问、播放组件的两种来源、开发页的关 |
| `apps/web/tests/stage.test.ts`、`lesson.test.ts`、`build-output.test.ts` | 引用 `packages/stage` 与播放组件的文件清单加上预览；静态检查（不 fetch、不写存储、票据不进 DOM）覆盖预览文件；生产构建里没有预览页的路由与标记 |
| `apps/web/e2e/lesson-preview.spec.ts`（新） | 合成草稿：格式不对、好课坏课、播放两步、三处提问（有答疑、兜底、指着元素回放）、不发 POST、不出站、不写存储、axe |
| `apps/web/README.md`、`adapters/aya/content/LESSONS.md` | 开发页清单；手册流程加“预览”一步与第八节“在本机预览草稿” |

## 实现时定下的细节
1. **播放组件的参数是二选一**：正式页面的调用一个字都不改，所以“缺省不变”由类型保证；预览不传学生、学科与会话，组件里也就没有这些值可用。
2. **提问的规则照阿鸦**：校验提问对象 → `replayCursor` 回放到的那一步 → `answerFor`。与 `adapters/aya/src/methods/teach.ts` 的答疑同一顺序，所以预览拿到的回答与学生拿到的一致（前提是同一份讲评课）。
3. **剩余提问次数固定为 20**：播放组件要显示这个数；预览不模拟上限，手册与页面都写明。
4. **错误信息只有错误码与路径**：与 `check:lessons` 同一口径。预览页本身会显示讲解文字（作者在自己屏幕上看），但错误码里不带。
5. **文件大小上限 2 MB**：先看文件大小再读，读进来后按字节再核一次。

## 待人确认
- 无新增。规格第五节第 5 条（内部预览环境）照旧不做，需要时另起，属部署决定。
