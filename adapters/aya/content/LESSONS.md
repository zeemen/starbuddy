# 阿鸦讲评课 · 编写与审核手册

给写讲评课的教研、审讲评课的教研与人设审核人看。工程实现见 `src/lessons.ts`（读入与校验）、`src/pack/lesson-release.ts`（发布）、
`src/pack/lesson-check.ts`（自检与审核表）。规格：`specs/stage-lesson-staging`（发布闸门）、`specs/lesson-authoring-check`（本手册与自检）。

**三条底线**
- 讲评课里只写合成的或教研编写的讲解，**不写任何真实学生的作答、姓名或经历**（规则 8）。
- 草稿与审核记录在仓库外流转；进仓库的只有发布后的 `content/lessons.json`。
- 命令的输出只有编号、摘要、条数、错误码与位置，不带讲解文字。可以把输出贴进工单或 PR；讲解文字本身不要贴。

## 一、流程

| 步 | 谁 | 做什么 | 命令（在 `adapters/aya` 下） |
|---|---|---|---|
| 1 | 教研 | 按第二节写草稿（`aya-lesson-pack/1`，一份 JSON 里可以有多节课） | — |
| 2 | 教研 | 自检，改到每节都是 ✓ | `npm run check:lessons -- --draft 草稿.json` |
| 3 | 教研 | 出审核表：自检通过的课各一行，摘要已填好，结论留空 | `npm run check:lessons -- --draft 草稿.json --sheet 审核表.json` |
| 4 | 教研审核人 | 逐节审内容，在审核表填 `content_review`：`approved` 或 `rejected` | — |
| 5 | 人设审核人 | 先跑人设自检（家族级五类 + 禁语，只列位置），再逐节审台词与答疑，填 `persona_review` | 仓库根目录 `cd evals/persona && python -m governance lessons --draft <草稿的绝对路径>` |
| 6 | 工程 | 发布：只收两项都是 `approved`、且审的就是这一版内容的课 | `npm run build:lessons -- --draft 草稿.json --reviews 审核表.json` |
| 7 | 工程 | 复现核对：同一草稿与审核表重建，与写出的 `content/lessons.json` 逐字节比对 | `npm run check:lessons -- --draft 草稿.json --reviews 审核表.json --verify-published` |
| 8 | 工程 | 提交 `content/lessons.json` 的 PR，跑人设回归并附报告 | 仓库根目录 `make eval-persona` |

几点说明：
- **审核表要填完才能发布**：`build:lessons` 只认 `approved` 与 `rejected`。有一格留空，整份审核表不收，整包不发布。不打算这次发布的课，从审核表里删掉那一行。
- **改了内容就要重审**：摘要按内容算，改一个字摘要就变。再跑第 3 步，摘要没变的课保留原结论，变了的结论清空。
- **带上旧审核表再跑自检**：`--reviews 审核表.json` 会标出每节的审核状态（已通过、结论待填、审核后内容改过、没审、退回）。
- 第 6 步遇到一处问题就整包不写，适合最后一步；平时改稿用第 2 步，它逐节报，一节坏了不影响别的节。
- 第 5 步的人设自检要求草稿结构先合格（先过第 2 步）：结构不对时它只报“草稿结构不对”，不逐节报。有违规时退出码 1，与发布后 `make eval-persona` 报的是同一批问题。

## 二、草稿格式（`aya-lesson-pack/1`）

```json
{ "format": "aya-lesson-pack/1", "lessons": [ { 一节讲评课 }, … ] }
```

一节讲评课只有这六个字段，多一个字段不收：

| 字段 | 必填 | 写法 |
|---|---|---|
| `lesson_id` | 是 | 小写字母开头，只用小写字母、数字、`_`、`.`、`-`，最长 64 个字符 |
| `lesson_version` | 是 | 三段版本号，例如 `0.1.0` |
| `skill_node` | 是 | `aya:<节点 ID>`，节点必须在阿鸦内容包里 |
| `item_ref` | 否 | `aya:<题目 ID>`，讲的是哪道题；`skill_node` 必须是这道题的主节点 |
| `dsl` | 是 | 讲解 DSL：白板上每一步出现什么、谁在讲（第三节） |
| `script` | 是 | 台词稿：每一步说的话与预制答疑（第四节） |

同一编号与版本在一份草稿里只能出现一次。编号相同、版本不同，算两节课。

## 三、讲解 DSL（`dsl`）

格式以 `packages/stage/schema/stage-dsl-0.3.0.schema.json` 为准，这里只列要点：
- `dsl_version: "0.3.0"`；`title` 是讲评课标题，最多 40 个字；`canvas` 是画布大小；`roles` 写 `["teacher", "buddy"]`；有台词的讲解写 `narrated: true`。
- `steps` 是步骤，最多 100 步。每一步有 `id`，用 `say` 指向这一步说的那句台词编号；`actions` 是这一步的白板动作，每步最多 20 个，全课最多 500 个。动作有：
  - `speaker`：这一步谁在讲，`teacher`（阿鸦老师）或 `buddy`（点点），也可以是 `none`；
  - `write_text`：写一行字，最多 60 个字；`write_formula`：写一个公式，LaTeX 最长 200 个字符；
  - `draw_line`、`draw_shape`（矩形或椭圆）、`highlight`（高亮已有元素）、`point`（指向已有元素）、`clear`（擦掉）。
- 白板上的字与台词同一套安全检查：不收看不见的字符、HTML、链接与脚本。
- 标题与台词还要合插件契约的口径：不收尖括号（`<`、`>`）、控制字符与零宽字符。`x < y` 这类写法请改成“x 小于 y”。

## 四、台词稿（`script`）

```json
{ "dsl_version": "0.3.0", "lines": [ { "id": "l1", "role": "teacher", "text": "…" } ], "answers": [ { "step": "s1", "intent": "why_step", "line": "a1" } ] }
```

- **`lines`**：每句台词有编号、角色与正文，最多 100 句。
  - `role` 是 `teacher`（阿鸦老师）或 `buddy`（点点）。字幕台词的角色必须等于说这句时 `speaker` 指定的角色；
  - 每句 1 到 60 个字，最多两个句末标点（。！？!?），也就是一两句短句；
  - 每句台词都要被用到：字幕台词由某一步的 `say` 引用，答疑台词由 `answers` 引用，多余的不收。
- **`answers`**（预制答疑，可选，最多 100 条）：学生指着某一步问三种问题之一时，回答只能是这里写好、审过的那句台词，不调模型；没写的就不答。
  - `intent`：`why_step`（这一步为什么）、`what_is`（这是什么）、`where_from`（这个从哪来）。“再讲一遍”由页面自己重放，不用写；
  - 同一步、同一问法只能有一句；答疑台词不能兼作字幕台词，一句只答一处；答疑台词的角色要等于这一步讲解的角色。
- **谁的话归谁审**：老师的台词、答疑与板书归阿鸦（按阿鸦的禁语表与人设规格），点点的台词归点点。点点在课上不讲题、不判分。

## 五、每一关查什么、查不出什么

| 关 | 查什么 | 查不出什么 |
|---|---|---|
| 自检与发布时的读入（`check:lessons`、`build:lessons`） | 字段与格式、节点与题目对得上、DSL 与台词稿配对、字数与句数、文字安全、契约文字口径 | 讲得对不对、话术像不像这个角色 |
| C9 禁语词表（同上，严格模式） | 单句里有没有禁语 A–G 与平台级条目，按角色用各自的词表 | 只看词面，换个说法、跨句的问题看不出 |
| 教研审核（人） | 讲解对不对、步骤是否合理、是否适合学段 | — |
| 人设审核（人） | 称呼、语气、比喻、点点的边界，是否合人设规格 | — |
| 人设自检（`governance lessons --draft`，审核前）与人设回归（`make eval-persona`，发布后） | 同一套家族级检查：命名格式、比喻隔离、跨科静默、角色三型边界、模式一致，再按角色扫一遍禁语 | 漂移（为长对话设计）、转介（讲评课里没有学生倾诉） |
| 打开讲评课时（运行时） | 讲的是填空题时：学生还没提交那道题，板书或字幕台词里出现了答案，整节课先不下发 | 不是填空题的不查；自检与发布时也不查（要等学生作答状态） |

## 六、改一节已发布的课
- **改内容就升 `lesson_version`**：例如 `0.1.0` 改成 `0.2.0`，然后重走第一节第 2–8 步。
- 草稿里只留新版本，旧版本就从发布包里下架，用旧地址（`?v=0.1.0`）打开会显示“这节课打不开”。要让旧版本在过渡期还能打开，就在草稿里同时保留两节，两节都要有审核结论。

## 七、合成样例

下面是测试里用的合成讲评课（台词都带“合成”字样，不是人设语料）。`skill_node` 与 `item_ref` 要换成阿鸦内容包里真实存在的节点与题目，草稿才能通过自检。

```json
{
 "format": "aya-lesson-pack/1",
 "lessons": [
  {
   "lesson_id": "syn.lesson.example",
   "lesson_version": "0.1.0",
   "skill_node": "aya:<节点 ID>",
   "item_ref": "aya:<题目 ID>",
   "dsl": {
    "dsl_version": "0.3.0",
    "title": "（合成）讲评课",
    "canvas": { "width": 960, "height": 440 },
    "roles": ["teacher", "buddy"],
    "narrated": true,
    "steps": [
     { "id": "s1", "say": "l1", "actions": [ { "type": "speaker", "role": "teacher" }, { "type": "write_text", "id": "t1", "x": 40, "y": 64, "text": "（合成）第一行" } ] },
     { "id": "s2", "say": "l2", "actions": [ { "type": "speaker", "role": "buddy" } ] }
    ]
   },
   "script": {
    "dsl_version": "0.3.0",
    "lines": [
     { "id": "l1", "role": "teacher", "text": "（合成台词）先看第一行。" },
     { "id": "l2", "role": "buddy", "text": "（合成台词）我也来看看。" },
     { "id": "a1", "role": "teacher", "text": "（合成答疑）因为这样写清楚。" }
    ],
    "answers": [ { "step": "s1", "intent": "why_step", "line": "a1" } ]
   }
  }
 ]
}
```

自检通过时，输出类似（摘要按内容算）：

```
✓ syn.lesson.example@0.1.0  sha256:…  步骤 2，台词 阿鸦 1 / 点点 1，答疑 1
check-lessons: 1 节讲评课，自检通过 1 节（C9 词表 0.3.0，严格）
```
