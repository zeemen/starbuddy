# 讲评课草稿自检与审核表 · 实现记录

- 规格：`spec.md`（2026-11-29 用户确认，第五节五条都按默认）。

## PR 1：阿鸦的自检命令与编写手册

### 改了什么
| 位置 | 改动 |
|---|---|
| `adapters/aya/src/pack/lesson-check.ts`（新） | 逐节自检 `checkLessonDraft`、宽松读审核表 `parseReviewSheet`、审核表 `reviewSheet` / `serializeReviewSheet`、复现核对 `verifyPublished` |
| `adapters/aya/src/pack/lesson-release.ts` | 只把 `scanLessonTexts` 改为导出，发布逻辑不变 |
| `adapters/aya/scripts/check-lesson-draft.ts`（新）与 `npm run check:lessons` | 命令行：`--draft`、`--reviews`、`--sheet`、`--verify-published`、`--published` |
| `adapters/aya/content/LESSONS.md`（新） | 编写与审核手册：流程、草稿格式、讲解 DSL 与台词稿要点、每一关查什么、改已发布的课、合成样例 |
| `adapters/aya/README.md` | 命令表与“讲评课内容包”一节 |
| `adapters/aya/tests/lesson-check.test.ts`（新） | 8 条：逐节自检、编号不合格、只扫通过的课、审核状态、审核表、宽松读、复现核对、命令行全流程（接真实词表） |
| `adapters/aya/scripts/mutations.ts` | 新测试进变异的测试集；10 条变异 |

### 实现时定下的细节
1. **逐节读入用的是发布时同一个函数**：每节单独包成一份只有一节的草稿交给 `indexLessons`，错误信息里的 `lessons[0]` 换回这一节在草稿里的序号。所以自检与发布的规则不会分叉；代价是“重复的编号与版本”要另查（`indexLessons` 只在一份里查重），已补上。
2. **重复的课**：第一次出现照常自检，之后出现的标不合格。`build:lessons` 遇到重复整包失败，所以整体结论仍是不通过。
3. **台词条数只数字幕台词**，答疑单列条数；板书不算台词。
4. **C9 只扫自检通过的课**：不合格的课结构都不对，文字位置没法可靠地定，等改好再扫。
5. **审核状态多一种“结论待填”**（`pending`）：审核表允许留空，自检读审核表时按宽松口径；`build:lessons` 的读法不变，仍只认 `approved` / `rejected`。
6. **审核记录里有草稿外的课算不通过**：`build:lessons` 会因此失败，自检提前报出来；审核表里不再写这些行。
7. **复现核对加了 `--published`**：缺省比对 `content/lessons.json`，测试与演练可以指定别的文件，不用碰仓库里的发布包。不一致时按讲评课逐节比，再比发布记录；内容一样只是排版不同的，报“不是 build:lessons 写出的”。
8. **人设自检的提示**：命令末尾提示人设自检；PR 2 里已改成具体命令。

### 待人确认
- 无新增。

## PR 2：人设自检读草稿

### 改了什么
| 位置 | 改动 |
|---|---|
| `evals/persona/governance/lessons.py` | `load_pack` / `check_pack` 加 `draft` 参数：只有显式 `draft=True` 才收格式 1（`aya-lesson-pack/1`），此时也不再收格式 2；新增命令行入口 `main_lessons` |
| `evals/persona/governance/__main__.py` | 子命令 `lessons --draft <草稿> [--root] [--registry]` |
| `evals/persona/tests/test_governance.py` | 草稿与发布包报出同样的违规；运行器与缺省读法不收草稿（`make eval-persona` 遇到格式 1 记结构不对）；命令行输出位置、不带原文、退出码 |
| `evals/persona/scripts/mutations.py` | 3 条变异：运行器也收草稿、自检有违规也退出 0、自检不读草稿格式 |
| `evals/persona/README.md`、`adapters/aya/content/LESSONS.md`、`adapters/aya/scripts/check-lesson-draft.ts` | 说明与提示改成具体命令 |

### 实现时定下的细节
1. **草稿与发布包互不代替**：`draft=True` 只收格式 1，缺省只收格式 2。发布包当草稿传进来也报结构不对，免得审核人以为自己查的是草稿。
2. **一节结构不对，整份草稿报结构不对**：与运行器读发布包同一口径，不逐节报。逐节的结构问题由 `check:lessons` 报，所以手册写明先过 `check:lessons` 再跑人设自检。
3. **输出**：每节一行；有违规时逐条列出转写名、第几句、角色与检查名（禁语写规则编号），不列台词原文；末尾一行汇总。
4. **路径**：命令在 `evals/persona` 下运行，草稿路径按当前目录解析；手册里写“草稿的绝对路径”，免得相对路径对不上。

### 待人确认
- 无新增。
