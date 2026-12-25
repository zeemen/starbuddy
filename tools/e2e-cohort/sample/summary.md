# Gate 0 证据包（合成）

> **合成联调，不是内测结论。** 全部学生、家庭、作答均为固定种子生成的合成数据（仓库总则规则 8）；判分经 test 环境假供应商与各科 Rubric / 验证器得出，不代表任何真实学生或真实模型表现。
> 复测由 KGE-04 第二步的真实调度驱动（platform.retest_task；联调用合成、未签字的数学掌握配置，知行与文砺不配置）。合成配置下到不了复测时如实为 0 次，原因见 checks.json 的 retest_via_retest_task。英语未纳入（适配器搁置）。

- 合成学生：20 名；三科（数学 aya、语文 wenli、道法 zhixing）都有事件的：20 名
- 证据事件：aya 232，wenli 140，zhixing 54
- 节点查询行：214；复测（retest_task 驱动）：0 次
- 断言：全部通过
- 经 BFF 的计量切片：另建合成切片学生 5 名（每种作答模式 1 名，明细见 `bff_slice.csv`），数学诊断会话完成 4 个（结算）、放弃 1 个（释放），断言见 checks.json 的 metering_via_bff
- 基线回放直接调学习服务内部接口，写入前的计量记录由测试库函数代建：rerun_zero_new_rows 里的计量零新增是不经 BFF 的零；经 BFF 的预留、结算、释放与重放由 metering_via_bff 证明。

| 断言 | 结果 |
|---|---|
| all_calls_succeeded | 通过 |
| adapters_have_no_db_or_vendor_config | 通过 |
| coexistence | 通过 |
| diagnose_observations | 通过 |
| no_private_copies | 通过 |
| guardian_links_backed | 通过 |
| grade_envelope_provenance | 通过 |
| grade_rows_provenance | 通过 |
| retest_via_retest_task | 通过（0 次，未走到） |
| isolation_rls | 通过 |
| rerun_zero_new_rows | 通过 |
| rerun_same_result | 通过 |
| db_clients_only_learning_and_admin | 通过 |
| metering_via_bff | 通过 |
| retest_via_admitted_slice | 通过 |

## 复测切片（已准入的合成题）

- 基线 20 名学生如实 0 次复测（诊断无判分、联调的 6 道阿鸦题未准入 → 判分待复核，证据不计入）。本节在基线全部断言之后另建合成切片学生 4 名，只做 8 道已准入的合成阿鸦题（SYN-RT-*，经发布闸门签到 admitted），复测由 platform.retest_task 驱动：执行 2 次，明细见 `retest_slice.csv`，断言见 checks.json 的 retest_via_admitted_slice。
- 切片的阿鸦进程只在自己的进程环境里开候选版开关，仅为读合成内容包副本；副本的准入决定记录是全零占位摘要，不是真实准入依据（只在一次性库）。

| 学生 | 用例 | 复测轮任务 | hint_followup | 执行复测 | 复测判定 | 计入重放 |
|---|---|---|---|---|---|---|
| R01 | 同一节点两道不同的题独立做对 → 到“执行” → rung0 复测 → 复测做对 | 1 | 0 | 1 | correct | true |
| R02 | 同上（另一节点），复测做错 | 2 | 0 | 1 | incorrect | true |
| R03 | 两道都用 3 级提示做对 → hint_heavy，只建 hint_followup，联调调度不执行（反例） | 0 | 2 | 0 | — | — |
| R04 | 两道都做错 → 没有复测轮任务（反例） | 0 | 0 | 0 | — | — |

## 数据文件 SHA-256

- `students.csv` 9ab342410efe6767014f9144c1605de8f96f76a9b411a3f5c6a4f7ee327047ac
- `events.csv` 5cf29b901add67fab4eb2d9d891ae96ec595c9e8babd7a4d3d79e1b72c555744
- `nodes.csv` 636a37eed85e6f74d17006f3e2f5308a68a25386f731be566a6bba27497932f3
- `retests.csv` f9283cf27316e9ea2c1e263f0d88eb8d7ff3d3a28b437d17bf67c8c3ce57a7f4
- `bff_slice.csv` 129e349bd6308a5f9c389cd6d2f658ffc0dffc1e578dc7fd5fd71d323eaf2be6
- `retest_slice.csv` 10026d676b00977d96a3e664b7b0cb0f4e8e3c1b41a8b0f32c4d3f8ab966408a
- `checks.json` f8810075ab054dbaa98443d35964685b4f6804f2935f2377646ddd876f7f7c99

## 星图截图

- **星图 v0（3-H），掌握未写库，无点亮星；H5 合入后重截。** 页面状态只有 evidence_only / 中性底星（KGE-04 第二步前不写掌握），截图不是掌握结论。
- v0 截图只证明真实会话 + RLS 能打开该学生页（打不开未绑定学生的页）、星空等于在读科目；硬1 的同一学生模型主要由 events.csv、nodes.csv、checks.json 证明，截图只作辅证。
- `make gate0-evidence GATE0_STARMAP=1` 时生成 `starmap/`：合成学生经真实会话打开壳内星图页的截图（学生视角若干张、家长视角 1 张），`starmap/starmap.json` 记录 status（captured / failed）、页面路径、学生选取规则、视口、截取提交号、截图哈希与对账（每条规则在 v0 下的效力也写在里面）；对账不一致即 failed。
- 截图对应的页面版本与截取提交号见 `starmap/provenance.md`；与本证据包提交号不同时标“截图沿用”（只在星图页面改版时重截）。

运行元数据（提交号、契约与适配器版本、星图截图记录位置）见 `run_metadata.json`。
