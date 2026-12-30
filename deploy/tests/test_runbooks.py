"""LT-03 演练与回滚手册（deploy/runbooks）的静态核对：手册齐全、写明由人执行与两人复核；引用的迁移执行器子命令与参数真实存在、
确认串格式与执行器一致；连库一律 verify-full；只有占位、没有真实地址与凭据；演练对象是副本（-replica 标签 + --replica-host-allow）。"""
from __future__ import annotations

import re

import pytest

from conftest import DEPLOY

RB = DEPLOY / "runbooks"
MIGRATE = (DEPLOY / "migrate" / "migrate.py").read_text(encoding="utf-8")
DOCS = ["README.md", "rds-restore-and-migrate-rehearsal.md", "rollback.md", "weekly-restore-verify.md", "staging-first-deploy.md",
        "math-content-release.md"]


def text(name: str) -> str:
    return (RB / name).read_text(encoding="utf-8")


@pytest.mark.parametrize("name", DOCS)
def test_runbooks_exist_and_are_human_executed(name):
    t = text(name)
    assert "由人执行" in t or "由人" in t
    assert "复核" in t
    # 只有占位：没有真实主机名、IP（RFC 1918 网段说明除外）、账号 ID、凭据
    assert not re.search(r"[a-z0-9-]+\.(?:rds|pg)\.[a-z.]*aliyuncs\.com", t)
    assert not re.search(r"\b\d{16}\b|LTAI|password=|PGPASSWORD=", t)


def test_migrate_commands_match_executor():
    choices = re.search(r'choices=\(("plan"[^)]*)\)', MIGRATE).group(1)
    actions = set(x.strip().strip('"') for x in choices.split(","))
    assert "mark-replica" in actions
    flags = set(re.findall(r'add_argument\("(--[a-z-]+)"', MIGRATE))
    seen = 0
    for name in DOCS:
        for line in text(name).splitlines():
            m = re.search(r"migrate\.py ([a-z-]+)(.*)", line)
            if not m:
                continue
            seen += 1
            action, rest = m.group(1), m.group(2)
            assert action in actions, line
            for f in re.findall(r"(--[a-z-]+)", rest):
                assert f in flags, f"{name}：{f} 不是迁移执行器的参数"
            # 决定记录（续）第 5 条：主 / 副分用不同变量；副本命令带 --replica --replica-host-allow，主实例命令不带
            env = re.search(r"--dsn-env (\S+)", rest)
            assert env and env.group(1) in ("PRIMARY_DSN", "REPLICA_DSN"), f"{name}：迁移命令必须用 --dsn-env 选主 / 副：{line}"
            label = re.search(r"--target-label (\S+)", rest).group(1)
            if env.group(1) == "REPLICA_DSN":
                assert label == "staging-replica", line
                if action != "plan":
                    assert "--replica --replica-host-allow <副本内网主机名>" in rest, line
            else:
                assert label == "staging" and "--replica" not in rest and action in ("plan", "up", "down"), line
            c = re.search(r"--confirm (\S+)", rest)
            if c and c.group(1) != "x":
                parts = c.group(1).split(":")
                if action == "mark-replica":
                    assert parts[:3] == ["staging", "mark-replica", "staging-replica"] and parts[3] == "<服务端地址>", line
                else:
                    assert parts[1] == action and parts[0] == label and parts[2].startswith("<"), line
    assert seen >= 7



def test_first_deploy_migrates_to_0074_then_0075_after_web():
    # 2026-12-12 用户确认：主实例首次只迁到 0074（与当前镜像一致），0075（孩子 5 项回答对家长生效）在前端上线、核对页面提示之后单独执行
    t = first()
    s33 = t[t.index("\n### 3.3 "):t.index("\n## 4. ")]
    assert "plan --dsn-env PRIMARY_DSN --target-label staging --to 0074" in s33
    assert "up --dsn-env PRIMARY_DSN --target-label staging --to 0074 --confirm staging:up:<个数>:0074" in s33
    assert "一次到 0066" not in t and "最后版本 0066" not in t
    migs = sorted(p.name[:4] for p in (ROOT / "db" / "migrations").glob("*.up.sql"))
    assert migs[-1] == "0098", "新增迁移后同步手册 3.2、3.3、第 4 节第 7 / 7a / 7b / 7c / 7d / 7e / 7f / 7g / 7h / 7i / 7j / 7k / 7l / 7m / 7n 步与核对清单 D2、4-12a、4-12b、4-12c、4-12d、4-12e、4-12f、4-12g、4-12h、4-12i、4-12j、4-12k、4-12l、4-12m、4-12n、4-12o"
    for v in migs[66:74]:  # 0067–0074 在 3.3 第 2 步逐个说明
        assert v in s33, v
    assert "0079" in s33 and "执行之前删除的二次确认一律出错" in s33, "0079 与当前 BFF 镜像的依赖写在 3.3 第 2 步"
    assert "0080" in s33 and "执行之前提醒接口一律出错" in s33, "0080 与当前 BFF 镜像的依赖写在 3.3 第 2 步"
    assert "0081" in s33 and "执行之前导出一律出错" in s33 and "retention-purge" in s33, "0081 与当前 BFF、调度器镜像的依赖写在 3.3 第 2 步"
    assert "0082" in s33 and "不受部署先后约束" in s33, "0082 与镜像无先后依赖，写在 3.3 第 2 步"
    assert "0083（删除覆盖的已知缺口" in s33 and "不受部署先后约束" in s33, "0083 与镜像无先后依赖，写在 3.3 第 2 步"
    assert "0084（档案页阻断记录守卫关 JIT" in s33 and "不受部署先后约束" in s33, "0084 与镜像无先后依赖，写在 3.3 第 2 步"
    s4 = t[t.index("\n## 4. "):t.index("\n## 5. ")]
    web = s4.index("50-web.yaml")
    step = s4.index("**迁移 0075–0084")
    assert web < step and "--confirm staging:up:<个数>:0084" in s4[step:] and "guard_staff_account" in s4[step:] and "profile_page_check_guard" in s4[step:]
    assert s4.index("web Service 的地址必须是 VPC 内网地址") < step, "第 6 步的说明留在第 6 步"
    s32 = t[t.index("\n### 3.2 "):t.index("\n### 3.3 ")]
    assert "--confirm staging-replica:up:<个数>:0084" in s32 and "--to 0085 --confirm staging-replica:up:<个数>:0085" in s32
    assert "--to 0086 --confirm staging-replica:up:<个数>:0086" in s32 and "platform.route_meter_check(uuid)" in s32
    assert "--to 0087 --confirm staging-replica:up:<个数>:0087" in s32 and "'evidence_level', 'SELECT'" in s32
    assert "--to 0088 --confirm staging-replica:up:<个数>:0088" in s32 and "'requested_by_kind', 'SELECT'" in s32
    assert "--to 0089 --confirm staging-replica:up:<个数>:0089" in s32 and "0089 authz" in s32
    assert "--to 0090 --confirm staging-replica:up:<个数>:0090" in s32 and "slip_followup" in s32
    assert "--to 0091 --confirm staging-replica:up:<个数>:0091" in s32 and "verification_below_claim" in s32
    assert "--to 0092 --confirm staging-replica:up:<个数>:0092" in s32 and "insight.monthly_live_node" in s32
    assert "--to 0093 --confirm staging-replica:up:<个数>:0093" in s32 and "'item_type', 'UPDATE'" in s32
    assert "--to 0094 --confirm staging-replica:up:<个数>:0094" in s32 and "platform.practice_hint" in s32
    assert "--to 0095 --confirm staging-replica:up:<个数>:0095" in s32 and "platform.record_referral(uuid, text)" in s32
    assert "--to 0096 --confirm staging-replica:up:<个数>:0096" in s32 and "platform.referral_contact(uuid)" in s32
    assert "--to 0097 --confirm staging-replica:up:<个数>:0097" in s32 and "platform.retention_purge_referral_notice" in s32
    assert "--confirm staging-replica:up:<个数>:0098" in s32 and "分十六批" in s32 and "LIKE '%90 days%'" in s32
    # 0085（B12 两人审核）不随 0075–0084：审核台新镜像上线、在职 staff 至少两名之后单独执行（第 7a 步，2026-12-17）
    assert "0085（审核台两人审核" in s33 and "不随这一批" in s33
    assert "--to 0084 --confirm staging:up:<个数>:0084" in s4[step:]
    step85 = s4.index("**迁移 0085")
    assert step < step85 and "--to 0085 --confirm staging:up:<个数>:0085" in s4[step85:] and "至少两名" in s4[step85:]
    # 0086（B06① 路由核对计量）排在 0085 之后：0085 执行之后单独执行（第 7b 步），学习服务镜像不用换
    assert "0086（模型路由接口核对计量" in s33 and "也不随这一批" in s33
    step86 = s4.index("**迁移 0086")
    assert step85 < step86 and "--to 0086 --confirm staging:up:<个数>:0086" in s4[step86:] and "down --dsn-env PRIMARY_DSN --target-label staging --to 0085" in s4[step86:]
    # 0087（B18 观测与错因带等级）排在 0086 之后：0086 执行之后单独执行（第 7c 步），执行后重启学习服务
    assert "0087（能力观测与错因带证据等级" in s33 and "同样不随这一批" in s33 and "执行之后要重启学习服务" in s33
    step87 = s4.index("**迁移 0087")
    step88 = s4.index("**迁移 0088")
    tail87 = s4[step87:step88]
    assert step86 < step87 and "--to 0087 --confirm staging:up:<个数>:0087" in tail87 and "--to 0086 --confirm staging:down:<个数>:0086" in tail87
    assert tail87.count("rollout restart deployment/learning") == 2, "执行后、回滚后都重启学习服务"
    # 0088（B16 本人导出与删除）排在 0087 之后：0087 执行之后单独执行（第 7d 步），镜像不用换、不受部署先后约束
    assert "0088（14 周岁以上学生本人的导出与删除" in s33 and "self_data_rights" in s33
    step89 = s4.index("**迁移 0089")
    tail88 = s4[step88:step89]
    assert "--to 0088 --confirm staging:up:<个数>:0088" in tail88 and "--to 0087 --confirm staging:down:<个数>:0087" in tail88
    assert "rollout restart" not in tail88 and "self_data_rights" in tail88
    # 0089（B16 导出加入原始作答）排在 0088 之后：0088 执行之后单独执行（第 7e 步），镜像不用换、不受部署先后约束
    assert "0089（导出包加入原始作答" in s33 and "不受部署先后约束" in s33
    step90 = s4.index("**迁移 0090")
    tail89 = s4[step89:step90]
    assert "--to 0089 --confirm staging:up:<个数>:0089" in tail89 and "--to 0088 --confirm staging:down:<个数>:0088" in tail89
    assert "rollout restart" not in tail89 and "'request_idempotency_key', 'SELECT'" in tail89 and "法律意见" in tail89
    # 0090（T28 复测任务加原因 slip_followup）排在 0089 之后：0089 执行之后单独执行（第 7f 步），镜像不用换、不受部署先后约束
    assert "0090（复测任务加原因 `slip_followup`" in s33 and "不受部署先后约束" in s33
    step91 = s4.index("**迁移 0091")
    tail90 = s4[step90:step91]
    assert "--to 0090 --confirm staging:up:<个数>:0090" in tail90 and "--to 0089 --confirm staging:down:<个数>:0089" in tail90
    assert "rollout restart" not in tail90 and "retest_task_reason_check" in tail90 and "中止" in tail90
    # 0091（T28 异议流转表加“验证低于判断所述”结案）排在 0090 之后：0090 执行之后单独执行（第 7g 步），镜像不用换、不受部署先后约束
    assert "0091（异议流转表加“验证低于判断所述”结案" in s33 and "不受部署先后约束" in s33
    step92 = s4.index("**迁移 0092")
    tail91 = s4[step91:step92]
    assert "--to 0091 --confirm staging:up:<个数>:0091" in tail91 and "--to 0090 --confirm staging:down:<个数>:0090" in tail91
    assert "rollout restart" not in tail91 and "verification_below_claim" in tail91 and "中止" in tail91
    # 0092（月度计划读时复核门槛）排在 0091 之后：0091 执行之后单独执行（第 7h 步），镜像不用换、不受部署先后约束
    assert "0092（月度计划读时复核门槛" in s33 and "不受部署先后约束" in s33
    step93 = s4.index("**迁移 0093")
    tail92 = s4[step92:step93]
    assert "--to 0092 --confirm staging:up:<个数>:0092" in tail92 and "--to 0091 --confirm staging:down:<个数>:0091" in tail92
    assert "rollout restart" not in tail92 and "insight.monthly_live_node" in tail92
    # 0093（题目登记加题型）排在 0092 之后单独执行（第 7i 步）；内容登记写这一列，必须排在它之后
    assert "0093（题目登记加题型" in s33 and "必须排在 0093 之后" in s33
    step94 = s4.index("**迁移 0094")
    tail93 = s4[step93:step94]
    assert "--to 0093 --confirm staging:up:<个数>:0093" in tail93 and "--to 0092 --confirm staging:down:<个数>:0092" in tail93
    assert "rollout restart" not in tail93 and "SELECT count(*) FROM platform.item" in tail93 and "之后才做内容登记" in tail93
    # 0094（再练提示记录）排在 0093 之后单独执行（第 7j 步）；学习服务只在启动时查表，执行后、回滚后都要重启
    assert "0094（再练提示记录" in s33 and "执行之后要重启学习服务" in s33[s33.index("0094（再练提示记录"):]
    step95 = s4.index("**迁移 0095")
    tail94 = s4[step94:step95]
    assert "--to 0094 --confirm staging:up:<个数>:0094" in tail94 and "--to 0093 --confirm staging:down:<个数>:0093" in tail94
    assert tail94.count("rollout restart deployment/learning") == 2 and "practice_hints_unavailable" in tail94
    # 0095（转介记录）排在 0094 之后单独执行（第 7k 步）；学习服务直接调库函数，不用重启；跟进人由 DBA 指定
    assert "0095（转介记录" in s33 and "不受部署先后约束" in s33[s33.index("0095（转介记录"):]
    step96 = s4.index("**迁移 0096")
    tail95 = s4[step95:step96]
    assert "--to 0095 --confirm staging:up:<个数>:0095" in tail95 and "--to 0094 --confirm staging:down:<个数>:0094" in tail95
    assert "rollout restart" not in tail95 and "'referral_followup'" in tail95 and "referral_record_failed" in tail95
    # 0096（转介跟进人查看监护人手机号）排在 0095 之后单独执行（第 7l 步）；不用重启；真实数据之前隐私政策要写明用途
    assert "0096（转介跟进人查看监护人手机号" in s33 and "隐私政策" in s33[s33.index("0096（转介跟进人"):]
    step97 = s4.index("**迁移 0097")
    tail96 = s4[step96:step97]
    assert "--to 0096 --confirm staging:up:<个数>:0096" in tail96 and "--to 0095 --confirm staging:down:<个数>:0095" in tail96
    assert "rollout restart" not in tail96 and "contact_views" in tail96 and "'platform.account_contact', 'SELECT'" in tail96
    # 0097（转介记录保留期清理）排在 0096 之后单独执行（第 7m 步），先于带这张表清理的调度器镜像
    assert "0097（转介记录保留期清理" in s33 and "要先有 0097" in s33
    step98 = s4.index("**迁移 0098")
    tail97 = s4[step97:step98]
    assert "--to 0097 --confirm staging:up:<个数>:0097" in tail97 and "--to 0096 --confirm staging:down:<个数>:0096" in tail97
    assert "rollout restart" not in tail97 and "再换带这张表清理的调度器镜像" in tail97 and "隐私政策" in tail97
    # 0098（只触发 1 次的 90 天后删）排在 0097 之后单独执行（第 7n 步）；只换函数，不用换镜像
    assert "0098（只触发 1 次的转介记录" in s33 and "不受部署先后约束" in s33[s33.index("0098（只触发 1 次的转介记录"):]
    tail98 = s4[step98:s4.index("7. **服务间 readyz", step98)]
    assert "--confirm staging:up:<个数>:0098" in tail98 and "--to 0097 --confirm staging:down:<个数>:0097" in tail98
    assert "rollout restart" not in tail98 and "不用换镜像" in tail98 and "隐私政策" in tail98
    assert "这一题的答案家长能看到，也能删掉。" in s4[step:]
    page = (ROOT / "apps" / "web" / "src" / "app" / "onboarding" / "[studentId]" / "page.tsx").read_text(encoding="utf-8")
    assert "这一题的答案家长能看到，也能删掉。" in page, "手册核对的页面提示要与前端一致"
    cl = text("staging-first-deploy-checklist.md")
    row311 = re.search(r"^\| 3-11 \|([^\n]*)$", cl, re.M).group(1)
    assert "--to 0074" in row311 and "最后版本 0074" in row311, "核对清单 3-11 与手册 3.3 一致"
    row = re.search(r"^\| 4-12a \|([^\n]*)$", cl, re.M)
    assert row and "0075" in row.group(1) and "0076" in row.group(1) and "0077" in row.group(1) and "0078" in row.group(1) and "0079" in row.group(1) and "0080" in row.group(1) and "0081" in row.group(1) and "0082" in row.group(1) and "0083" in row.group(1) and "0084" in row.group(1) and "这一题的答案家长能看到，也能删掉。" in row.group(1)
    assert cl.index("| 4-12 |") < cl.index("| 4-12a |") < cl.index("| 4-12b |") < cl.index("| 4-12c |") < cl.index("| 4-12d |") < cl.index("| 4-12e |") < cl.index("| 4-12f |") < cl.index("| 4-12g |") < cl.index("| 4-12h |") < cl.index("| 4-12i |") < cl.index("| 4-12j |") < cl.index("| 4-12k |") < cl.index("| 4-12l |") < cl.index("| 4-12m |") < cl.index("| 4-12n |") < cl.index("| 4-12o |") < cl.index("| 4-13 |")
    row85 = re.search(r"^\| 4-12b \|([^\n]*)$", cl, re.M).group(1)
    assert "0085" in row85 and "至少两名" in row85 and "--to 0085 --confirm staging:up:<个数>:0085" in row85
    row86 = re.search(r"^\| 4-12c \|([^\n]*)$", cl, re.M).group(1)
    assert "0086" in row86 and "0085 已执行" in row86 and "--to 0086 --confirm staging:up:<个数>:0086" in row86
    row87 = re.search(r"^\| 4-12d \|([^\n]*)$", cl, re.M).group(1)
    assert "0087" in row87 and "0086 已执行" in row87 and "--to 0087 --confirm staging:up:<个数>:0087" in row87 and "重启学习服务" in row87
    row88 = re.search(r"^\| 4-12e \|([^\n]*)$", cl, re.M).group(1)
    assert "0088" in row88 and "0087 已执行" in row88 and "--to 0088 --confirm staging:up:<个数>:0088" in row88 and "self_data_rights" in row88
    row89 = re.search(r"^\| 4-12f \|([^\n]*)$", cl, re.M).group(1)
    assert "0089" in row89 and "0088 已执行" in row89 and "--to 0089 --confirm staging:up:<个数>:0089" in row89 and "法律意见" in row89
    row90 = re.search(r"^\| 4-12g \|([^\n]*)$", cl, re.M).group(1)
    assert "0090" in row90 and "0089 已执行" in row90 and "--to 0090 --confirm staging:up:<个数>:0090" in row90 and "slip_followup" in row90
    row91 = re.search(r"^\| 4-12h \|([^\n]*)$", cl, re.M).group(1)
    assert "0091" in row91 and "0090 已执行" in row91 and "--to 0091 --confirm staging:up:<个数>:0091" in row91 and "verification_below_claim" in row91
    row92 = re.search(r"^\| 4-12i \|([^\n]*)$", cl, re.M).group(1)
    assert "0092" in row92 and "0091 已执行" in row92 and "--to 0092 --confirm staging:up:<个数>:0092" in row92 and "insight.monthly_live_node" in row92
    row93 = re.search(r"^\| 4-12j \|([^\n]*)$", cl, re.M).group(1)
    assert "0093" in row93 and "0092 已执行" in row93 and "--to 0093 --confirm staging:up:<个数>:0093" in row93 and "内容登记排在它之后" in row93
    row94 = re.search(r"^\| 4-12k \|([^\n]*)$", cl, re.M).group(1)
    assert "0094" in row94 and "0093 已执行" in row94 and "staging:up:<个数>:0094" in row94 and "重启学习服务" in row94
    row95 = re.search(r"^\| 4-12l \|([^\n]*)$", cl, re.M).group(1)
    assert "0095" in row95 and "0094 已执行" in row95 and "--to 0095 --confirm staging:up:<个数>:0095" in row95 and "referral_followup" in row95
    row96 = re.search(r"^\| 4-12m \|([^\n]*)$", cl, re.M).group(1)
    assert "0096" in row96 and "0095 已执行" in row96 and "--to 0096 --confirm staging:up:<个数>:0096" in row96 and "隐私政策" in row96
    row97 = re.search(r"^\| 4-12n \|([^\n]*)$", cl, re.M).group(1)
    assert "0097" in row97 and "0096 已执行" in row97 and "--to 0097 --confirm staging:up:<个数>:0097" in row97 and "调度器镜像" in row97
    row98 = re.search(r"^\| 4-12o \|([^\n]*)$", cl, re.M).group(1)
    assert "0098" in row98 and "0097 已执行" in row98 and "--confirm staging:up:<个数>:0098" in row98 and "不用换镜像" in row98


def test_rehearsal_targets_replica_with_tls():
    t = text("rds-restore-and-migrate-rehearsal.md")
    assert "--target-label staging-replica --replica" in t and "--replica-host-allow <副本内网主机名>" in t
    assert "恢复到新实例" in t and "不申请外网地址" in t and "按时间点" in t
    for dsn in re.findall(r"postgresql://\S+", t):
        assert "sslmode=verify-full" in dsn and "sslrootcert=" in dsn, dsn
    assert "mark-replica" in t and "UPDATE deploy_meta.target" not in t, "副本改标签只用执行器子命令，不手写 SQL"
    assert "主实例上永远不执行 mark-replica" in t
    assert "export REPLICA_DSN=" in t and "export PRIMARY_DSN=" in t and "unset REPLICA_DSN" in t
    assert "MIGRATE_DSN" not in t
    assert "探针" in t and "NetworkPolicy" in t, "探针与 NetworkPolicy 列为演练核对项"


# ---------------------------------------------------------------- LT-05 每周恢复校验（deploy/runbooks/restore_verify.py）
import importlib.util  # noqa: E402
import json  # noqa: E402
import sys  # noqa: E402

_spec = importlib.util.spec_from_file_location("restore_verify", RB / "restore_verify.py")
RV = importlib.util.module_from_spec(_spec)
assert _spec.loader is not None
sys.modules["restore_verify"] = RV
_spec.loader.exec_module(RV)
M = RV.M
import hashlib  # noqa: E402

SHA = {v: hashlib.sha256(f"-- {v}".encode()).hexdigest() for v in ("0001", "0002")}  # 与 _migs 写的合成迁移文件一致


class FakeDb:
    """按 SQL 内容回答的假副本（合成值）：标签、服务端地址、迁移账本、表清单、每张表的计数与校验和"""

    def __init__(self, label="staging-replica", addr="10.20.96.7", tables=None, ledger=None, role=("false", "true"), blocking="0") -> None:
        self.label, self.addr = label, addr
        self.tables = tables if tables is not None else {("platform", "account"): (3, "1" * 32), ("kge", "map_version"): (2, "2" * 32)}
        self.ledger = SHA if ledger is None else ledger
        self.role, self.blocking = role, blocking
        self.sql: list[str] = []

    def query(self, sql: str):
        self.sql.append(sql)
        if sql == RV.ROLE_SQL:
            return [list(self.role)]
        if sql == RV.RLS_BLOCKING_SQL:
            return [[self.blocking]]
        if "to_regclass" in sql:
            return [["t"]]
        if sql.startswith("SELECT label FROM deploy_meta.target"):
            return [[self.label]]
        if "inet_server_addr" in sql:
            return [[self.addr]]
        if "FROM deploy_meta.schema_migrations" in sql:
            return [[v, s] for v, s in sorted(self.ledger.items())]
        if sql == RV.TABLES_SQL:
            return [[s, t] for s, t in sorted(self.tables)]
        for (s, t), (n, c) in self.tables.items():
            if f'"{s}"."{t}"' in sql:
                return [[str(n), c]]
        raise AssertionError(sql)

    def execute(self, sql: str):
        raise AssertionError("校验不应写库")


def _migs(tmp_path):
    out = []
    for v in SHA:
        up, down = tmp_path / f"{v}_x.up.sql", tmp_path / f"{v}_x.down.sql"
        up.write_text(f"-- {v}", encoding="utf-8")
        down.write_text("--", encoding="utf-8")
        out.append(M.Migration(v, "x", up, down))
    return out


def test_restore_verify_gates_like_mark_replica(monkeypatch):
    monkeypatch.setattr(M.socket if hasattr(M, "socket") else __import__("socket"), "getaddrinfo",
                        lambda h, _p: [(0, 0, 0, "", ("10.20.96.7", 0))] if h == "replica.internal.invalid" else [])
    allow = {"replica.internal.invalid"}
    assert RV.gate(FakeDb(), allow, "staging-replica:verify:10.20.96.7") == "10.20.96.7"
    with pytest.raises(M.Refused):
        RV.gate(FakeDb(label="staging"), allow, "staging-replica:verify:10.20.96.7")  # 主实例的标签：拒绝
    with pytest.raises(M.Refused):
        RV.gate(FakeDb(), allow, "x")  # 确认串不对：只打印，不读表
    with pytest.raises(M.Refused):
        RV.gate(FakeDb(addr="10.20.96.99"), allow, "staging-replica:verify:10.20.96.99")  # 不是放行主机的地址
    with pytest.raises(M.Refused):
        RV.gate(FakeDb(addr="47.1.2.3"), allow, "staging-replica:verify:47.1.2.3")  # 公网地址
    with pytest.raises(M.Refused):
        M.strict_replica_hosts("postgresql://u@primary.internal.invalid/x", allow)
    # 安全审查 C：校验角色必须看得到全部行——超级用户或 BYPASSRLS；否则开了 RLS 的表都要归它所有且没有 FORCE
    ok = "staging-replica:verify:10.20.96.7"
    assert RV.gate(FakeDb(role=("true", "false")), allow, ok) == "10.20.96.7"
    assert RV.gate(FakeDb(role=("false", "false"), blocking="0"), allow, ok) == "10.20.96.7"
    for bad in (FakeDb(role=("false", "false"), blocking="3"), FakeDb(role=("false", "false"), blocking=""), FakeDb(role=())):
        with pytest.raises(M.Refused):
            RV.gate(bad, allow, ok)
        assert not any("string_agg" in q for q in bad.sql), "拒绝时还没读任何业务表"


def test_restore_verify_prompts_go_to_stderr_and_queries_are_read_only_transactions(monkeypatch, capsys):
    monkeypatch.setattr(M.socket if hasattr(M, "socket") else __import__("socket"), "getaddrinfo",
                        lambda h, _p: [(0, 0, 0, "", ("10.20.96.7", 0))] if h == "replica.internal.invalid" else [])
    RV.gate(FakeDb(), {"replica.internal.invalid"}, "staging-replica:verify:10.20.96.7")
    cap = capsys.readouterr()
    assert cap.out == "" and "确认串" in cap.err, "提示写标准错误，标准输出只留报告"
    calls: list[list[str]] = []

    class P(RV.ReadOnlyPsql):
        def __init__(self) -> None:  # 不找 psql、不连库
            pass

        def _run(self, args, *, stdin=None):
            calls.append(args)
            return "1\tx\n"
    assert P().query("SELECT 1") == [["1", "x"]]
    cs = [calls[0][i + 1] for i, a in enumerate(calls[0]) if a == "-c"]
    assert cs == ["SET default_transaction_read_only = on", "BEGIN TRANSACTION READ ONLY", "SET LOCAL row_security = off", "SELECT 1", "COMMIT"]
    with pytest.raises(M.Failed):
        P().execute("DELETE FROM x")
    assert set(RV.SUBJECT_SCHEMAS) == {"aya", "zhixing", "wenli", "echo"} and all(f"'{s}'" in RV.TABLES_SQL for s in RV.SCHEMAS)


def test_restore_verify_cli_refuses_before_connecting(monkeypatch, capsys):
    monkeypatch.setenv("PRIMARY_DSN", "postgresql://u@primary.internal.invalid/x")
    monkeypatch.setenv("REPLICA_DSN", "postgresql://u@replica.internal.invalid/x?sslmode=verify-full&sslrootcert=/x")
    base = ["--target-label", "staging-replica", "--replica", "--replica-host-allow", "replica.internal.invalid", "--psql", "/nonexistent/psql"]
    assert RV.main(["--dsn-env", "PRIMARY_DSN", *base]) == 2, "主实例变量一律拒绝"
    assert RV.main(["--dsn-env", "REPLICA_DSN", "--target-label", "staging", "--replica", "--replica-host-allow", "x"]) == 2
    assert RV.main(["--dsn-env", "REPLICA_DSN", "--target-label", "staging-replica"]) == 2, "没有 --replica 与放行主机"
    assert RV.main(["--dsn-env", "REPLICA_DSN", "--target-label", "staging-replica", "--replica", "--replica-host-allow", "other.invalid"]) == 2
    monkeypatch.setenv("REPLICA_DSN", "postgresql://u:pw@replica.internal.invalid/x")
    assert RV.main(["--dsn-env", "REPLICA_DSN", *base]) == 2, "连接串带口令拒绝"
    assert "pw" not in capsys.readouterr().err


def test_restore_verify_collects_counts_and_checksums_read_only(tmp_path):
    db = FakeDb()
    report = RV.collect(db, _migs(tmp_path), "10.20.96.7")
    assert report["tables"] == {"kge.map_version": {"rows": 2, "checksum": "2" * 32}, "platform.account": {"rows": 3, "checksum": "1" * 32}}
    assert report["migrations"]["count"] == 2 and report["migrations"]["last"] == "0002"
    assert all(q.lstrip().upper().startswith("SELECT") for q in db.sql), "只读：只有 SELECT"
    assert any("string_agg(md5(t::text), '' ORDER BY md5(t::text))" in q for q in db.sql), "校验和与行顺序无关"
    with pytest.raises(M.Failed):
        RV.collect(FakeDb(ledger={"0001": "f" * 64}), _migs(tmp_path), "10.20.96.7")  # 账本 sha256 与仓库不一致
    with pytest.raises(M.Failed):
        RV.collect(FakeDb(tables={}), _migs(tmp_path), "10.20.96.7")
    with pytest.raises(M.Failed):
        RV.quote_ident('x"; DROP TABLE y; --')


def test_restore_verify_compare_with_last_week(tmp_path):
    cur = RV.collect(FakeDb(), _migs(tmp_path), "10.20.96.7")
    same = json.loads(json.dumps(cur))
    assert RV.compare(cur, same, set()) == ([], [])
    old = json.loads(json.dumps(cur))
    old["tables"]["platform.account"]["rows"] = 5
    old["tables"]["platform.gone"] = {"rows": 1, "checksum": "3" * 32}
    problems, _ = RV.compare(cur, old, set())
    assert any("platform.account" in p and "减到" in p for p in problems) and any("platform.gone" in p for p in problems)
    problems, _ = RV.compare(cur, old, {"platform.account"})
    assert not any("platform.account" in p for p in problems)
    changed = json.loads(json.dumps(cur))
    changed["tables"]["kge.map_version"]["checksum"] = "9" * 32
    problems, notes = RV.compare(cur, changed, set())
    assert problems == [] and any("kge.map_version" in n for n in notes)
    fewer = json.loads(json.dumps(cur))
    fewer["migrations"]["count"] = 3
    assert RV.compare(cur, fewer, set())[0]
    assert RV.compare(cur, {"kind": "other"}, set())[0]


def test_weekly_runbook_uses_verify_script():
    t = text("weekly-restore-verify.md")
    assert "restore_verify.py --dsn-env REPLICA_DSN --target-label staging-replica --replica --replica-host-allow <副本内网主机名>" in t
    assert "--confirm staging-replica:verify:<服务端地址>" in t and "--baseline" in t and "PRIMARY_DSN" in t
    assert "不含任何行内容" in t and "每周" in t
    src = (RB / "restore_verify.py").read_text(encoding="utf-8")
    for needed in ("M.strict_replica_hosts(dsn, allow)", "M.check_replica_server(", "SET default_transaction_read_only = on",
                   "BEGIN TRANSACTION READ ONLY", "SET LOCAL row_security = off", "check_role(db)", "M.check_applied(migs, done)", "O_EXCL"):
        assert needed in src, needed


def test_rollback_covers_app_migration_pitr_and_iac():
    t = text("rollback.md")
    for must in ("kubectl -n starbuddy-staging set image", "@sha256:", "migrate.py down", "按时间点恢复", "sslmode=verify-full",
                 "删除保护", "Recreate", "/readyz"):
        assert must in t, must


# ---------------------------------------------------------------- staging 首次部署与走查手册（LT-01 至 LT-05 串联）
# 手册里的命令、Makefile 目标、脚本路径、变量名、Terraform 资源地址、k8s 名字、指标与告警名都必须在仓库里真实存在；
# 改了脚本 / IaC / 清单而没改手册，这里会失败。
FIRST = "staging-first-deploy.md"
IAC = DEPLOY / "iac" / "alicloud"
K8S = (DEPLOY / "k8s" / "staging.yaml").read_text(encoding="utf-8")
ROOT = DEPLOY.parent
MAKEFILE = (ROOT / "Makefile").read_text(encoding="utf-8")
TF = {p.name: p.read_text(encoding="utf-8") for p in sorted(IAC.glob("*.tf"))}

# 不在仓库里定义、由外部工具约定的变量名（逐个写明来源）
EXTERNAL_VARS = {
    "ALICLOUD_ACCESS_KEY", "ALICLOUD_SECRET_KEY", "ALICLOUD_SECURITY_TOKEN",  # aliyun/alicloud provider 与 Terraform OSS 后端
    "ALIBABA_CLOUD_ACCESS_KEY_ID", "ALIBABA_CLOUD_ACCESS_KEY_SECRET", "ALIBABA_CLOUD_SECURITY_TOKEN",  # 同上（新名字）
    "TF_DATA_DIR", "TF_INPUT",  # Terraform 命令行
    "COSIGN_PASSWORD",  # cosign 约定的私钥口令变量
}


def first() -> str:
    return text(FIRST)


def code_lines(t: str) -> list[str]:
    out, inside = [], False
    for line in t.splitlines():
        if line.strip().startswith("```"):
            inside = not inside
            continue
        if inside:
            out.append(line.strip())
    return out


def tf_resources() -> set[str]:
    return {f"{a}.{b}" for src in TF.values() for a, b in re.findall(r'^resource "(\w+)" "(\w+)"', src, re.M)}


def tf_variables() -> dict[str, str]:
    src = TF["variables.tf"]
    return {m.group(1): m.group(2) for m in re.finditer(r'^variable "(\w+)" \{(.*?)^\}', src, re.M | re.S)}


def test_first_deploy_sections_and_order():
    t = first()
    pos = [t.index(f"\n## {i}. ") for i in range(8)]
    assert pos == sorted(pos), "第 0–7 节齐全且按顺序"
    phases = ["**阶段 A：网络**", "**阶段 B：RDS / OSS / ACR / SLS**", "**阶段 C：ACK**", "**阶段 D：防火墙与 NAT**"]
    assert [t.index(p) for p in phases] == sorted(t.index(p) for p in phases)
    steps = ["1. **库连接核对**", "1a. **知识服务**", "2. **学习服务**", "3. **洞察服务**", "4. **调度器**", "5. **BFF**", "6. **前端、审核台后端**"]
    assert [t.index(s) for s in steps] == sorted(t.index(s) for s in steps)
    # 首次部署包含知识服务（D3，specs/knowledge-service-staging）：先于学习服务部署，不再删学习服务的两行变量，readyz 循环里有它
    assert "**首次部署包含知识服务（D3" in t
    assert t.index("kubectl apply -f <部署目录>/20-knowledge.yaml") < t.index("kubectl apply -f <部署目录>/10-learning.yaml")
    loop = next(x for x in t.splitlines() if x.strip().startswith("for u in http://10.96.100.10:8788/readyz"))
    assert "http://10.96.100.12:8790/readyz" in loop
    for body in (t, text("staging-first-deploy-checklist.md")):
        for stale in ("首次部署不含知识服务", "补部署后", "knowledge-snapshot", "首次部署不建", "删掉学习服务"):
            assert stale not in body, stale
    # 0058 先于学习服务：主实例迁移在部署学习服务之前
    assert t.index("migrate.py up --dsn-env PRIMARY_DSN") < t.index("kubectl apply -f <部署目录>/10-learning.yaml")
    assert t.index("rehearse --dsn-env REPLICA_DSN") < t.index("migrate.py up --dsn-env PRIMARY_DSN"), "副本演练先于主实例"


def test_first_deploy_follows_lt03_decision_7():
    t = first()
    for must in ("逐次确认", "不执行 destroy", "OSS 远程后端", "锁表", "不落仓库", "Claude 不读取、不打印其值"):
        assert must in t, must
    # 计划审阅清单（必须列出的五项）
    for must in ("新增 / 修改 / 删除数量", "包年包月或按量计费资源", "安全组与出网规则", "公网暴露检查", "加密与 RAM 变更"):
        assert must in t, must
    lines = code_lines(t)
    assert not any("destroy" in ln for ln in lines), "命令里不出现 destroy"
    tf_lines = [ln for ln in lines if ln.startswith("terraform ")]
    assert tf_lines and all(ln.startswith("terraform -chdir=deploy/iac/alicloud ") for ln in tf_lines)
    plans = [ln for ln in tf_lines if " plan " in ln]
    applies = [ln for ln in tf_lines if " apply " in ln]
    assert plans and all(re.search(r" -out=<计划目录>/\S+\.tfplan", ln) for ln in plans), "plan 一律 -out 到仓库之外的计划目录"
    assert applies and all(re.search(r"<计划目录>/\S+\.tfplan$", ln) and "auto-approve" not in ln for ln in applies), "apply 只用已审阅的计划文件"
    inits = [ln for ln in tf_lines if " init " in ln]
    assert inits and all("-backend-config=<计划目录>/backend.hcl" in ln for ln in inits)


def test_first_deploy_terraform_matches_iac():
    t = first()
    # 版本约束与 versions.tf 一致
    assert '">= 1.6.0, < 2.0.0"' in TF["versions.tf"] and ">= 1.6.0, < 2.0.0" in t
    assert '"~> 1.230"' in TF["versions.tf"] and "~> 1.230" in t
    assert 'backend "oss" {}' in TF["versions.tf"]
    # -backend-config 参数清单：OSS 后端的参数名
    section = t[t.index("### 1.2"):t.index("### 1.3")]
    keys = set(re.findall(r"^\| `([a-z_]+)` \|", section, re.M))
    assert keys == {"bucket", "prefix", "key", "region", "tablestore_endpoint", "tablestore_table", "encrypt", "acl"}, keys
    # 分阶段的 -target 都是真实资源，且四个阶段合起来恰好覆盖全部资源（每个资源只出现在一个阶段）
    targets = re.findall(r"-target=(\S+)", t[t.index("### 1.6"):t.index("\n## 2. ")])
    assert len(targets) == len(set(targets)), "同一资源只在一个阶段创建"
    assert set(targets) == tf_resources(), sorted(set(targets) ^ tf_resources())
    # 必填变量（没有缺省值的）与 0.6 第 4 条一致
    v = tf_variables()
    required = {n for n, body in v.items() if not re.search(r"^\s*default\s*=", body, re.M)}
    item = re.search(r"4\. `terraform\.tfvars` 必填项(.*?)\n\n", t, re.S).group(1)
    assert set(re.findall(r"`([a-z0-9_]+)`", item)) == required, required
    # 输出名真实存在
    outputs = set(re.findall(r'^output "(\w+)"', TF["outputs.tf"], re.M))
    for o in ("slb_acl_id", "log_project"):
        assert f"`{o}`" in t and o in outputs, o
    assert "rds_private_host" in outputs
    # 确认变量：bool、无缺省值、不再有变量级 == true 校验（LT-03 决定记录第 8 条；IaC 改了要同步改手册 0.6 第 1 条）
    assert "== true" not in v["nat_firewall_confirmed"] and re.search(r"type\s*=\s*bool", v["nat_firewall_confirmed"])
    assert "-var nat_firewall_confirmed=false" in t and "R11" in t
    # 静态检查命令与脚本一致
    sh = (DEPLOY / "scripts" / "iac-validate.sh").read_text(encoding="utf-8")
    assert "--skip-download" in sh and "IAC_PLUGIN_DIR" in sh and "CHECKPOINT_DISABLE=1" in sh and "TF_IN_AUTOMATION" in sh
    assert "python3 -I deploy/iac/check_iac.py deploy/iac/alicloud" in t
    assert "python3 -I deploy/iac/check_iac.py deploy/iac/alicloud" in (DEPLOY / "scripts" / "deploy-check.sh").read_text(encoding="utf-8")


def test_first_deploy_make_targets_scripts_and_paths_exist():
    t = first()
    targets = set(re.findall(r"^([a-z][a-z0-9-]*):", MAKEFILE, re.M))
    used = re.findall(r"make ([a-z][a-z0-9-]*)((?: [A-Z_]+=\S+)*)", t)
    assert used
    for target, args in used:
        assert target in targets, f"Makefile 没有目标 {target}"
        for var in re.findall(r"([A-Z_]+)=", args):
            assert var in MAKEFILE or var in (DEPLOY / "scripts" / "iac-validate.sh").read_text(encoding="utf-8"), var
    paths = set(re.findall(r"\b((?:deploy|db|evals|services)/[A-Za-z0-9_./*-]+)", t))
    assert len(paths) >= 15
    for p in paths:
        p = p.rstrip(".")
        assert list(ROOT.glob(p)) or (ROOT / p).exists(), f"路径不存在：{p}"
    # 镜像：流水线入口与验签参数与 pipeline.sh 一致；摘要行数与镜像清单一致
    pipe = (DEPLOY / "ci" / "pipeline.sh").read_text(encoding="utf-8")
    assert "bash deploy/ci/pipeline.sh" in t and "bash deploy/ci/pipeline.sh" in (DEPLOY / "ci" / "flow.yaml").read_text(encoding="utf-8")
    assert "cosign verify --insecure-ignore-tlog=true --key" in pipe and "cosign verify --insecure-ignore-tlog=true --key" in t
    assert "verify-attestation --insecure-ignore-tlog=true" in pipe and "--type spdxjson" in pipe and "--type spdxjson" in t
    n = len([ln for ln in (DEPLOY / "ci" / "images.txt").read_text(encoding="utf-8").splitlines() if ln.strip() and not ln.startswith("#")])
    assert f"恰好 {n} 行" in t and f'-eq {n} ]' in pipe
    assert "db/bootstrap/roles.sql" in t and "--with-bootstrap" in t and "--to 0009" in t


def test_first_deploy_env_var_names_exist():
    t = first()
    inv = load_inventory_names()
    corpus = "\n".join(p.read_text(encoding="utf-8") for p in [
        *sorted((DEPLOY / "ci").glob("*")), *sorted((DEPLOY / "scripts").glob("*.sh")), DEPLOY / "migrate" / "migrate.py",
        *[RB / d for d in DOCS if d != FIRST], DEPLOY / "config" / "README.md", *sorted((DEPLOY / "k8s").glob("*.yaml")),
        DEPLOY / "flags" / "staging.yaml", ROOT / "Makefile", ROOT / "services" / "learning" / "learning" / "config.py"] if p.is_file())
    names = set(re.findall(r"\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b", t))
    assert {"PRIMARY_DSN", "REPLICA_DSN", "ACR_REGISTRY", "COSIGN_KEY_REF", "IAC_PLUGIN_DIR", "SMOKE_ENV"} <= names
    for n in names:
        ok = n in EXTERNAL_VARS or re.search(rf"\b{n}\b", corpus) or any(re.fullmatch(p, n) for p in inv)
        assert ok, f"变量名 {n} 在仓库里找不到（也不在外部工具约定的名单里）"
    # 0.5 表里只写名字：没有 NAME=值 的赋值（占位除外）
    section = t[t.index("### 0.5"):t.index("### 0.6")]
    assert not re.search(r"\b[A-Z][A-Z0-9_]+=[^<\s]", section)


def load_inventory_names() -> list[str]:
    import yaml
    inv = yaml.safe_load((DEPLOY / "config" / "env-inventory.yaml").read_text(encoding="utf-8"))
    pats = []
    for svc in inv["services"].values():
        for v in svc["vars"]:
            pats.append(re.sub(r"<[A-Z]+>", "[A-Z]+", re.escape(v["name"]).replace(r"\<", "<").replace(r"\>", ">")))
    return pats


def test_first_deploy_k8s_names_match_manifests():
    t = first()
    deployments = set(re.findall(r"kind: Deployment\nmetadata: \{name: ([a-z-]+),", K8S))
    containers = set(re.findall(r"^\s+- name: ([a-z-]+)\n\s+image: ", K8S, re.M))
    assert deployments == {"learning", "knowledge", "insight", "review-console", "bff", "web", "scheduler"}
    for d in re.findall(r"deployment/([a-z-]+)", t):
        assert d in deployments, d
    for c in re.findall(r" -c ([a-z-]+)", t):
        assert c in containers, c
    for a in re.findall(r"-l app=([a-z-]+)", t):
        assert a in deployments, a
    # Secret 名与键：与清单 secretKeyRef（含注释里待解开的接线行）和 kms.tf 的凭据名单一致
    app_secrets = set(re.findall(r'"(starbuddy-[a-z-]+)"', re.search(r"app_secrets = \[(.*?)\]", TF["kms.tf"], re.S).group(1)))
    table = t[t.index("| Secret | 键 |"):t.index("- 核对（只看名字")]
    rows = {m.group(1): m.group(2) for m in re.finditer(r"^\| `(starbuddy-[a-z-]+)` \| (.*)\|$", table, re.M)}
    assert set(rows) == app_secrets, sorted(set(rows) ^ app_secrets)
    for name, key in re.findall(r"secretKeyRef: \{name: ([a-z-]+), key: ([a-z-]+)\}", K8S):
        assert f"`{key}`" in rows[name], f"{name}/{key}"
    for f in re.findall(r"/run/config/([A-Za-z0-9.-]+)", K8S):
        assert f"`{f}`" in rows["starbuddy-signed-config"], f
    assert "/run/otp/otp.json" in K8S and "`otp.json`" in rows["starbuddy-staging-otp"]
    for name, key in re.findall(r"configMapKeyRef: \{name: ([a-z-]+), key: ([a-z-]+)\}", K8S):
        assert f"`{name}`" in t and f"`{key}`" in t, f"{name}/{key}"
    assert "configMap: {name: starbuddy-rds-ca}" in K8S and "`starbuddy-rds-ca`" in t and "`ca.pem`" in t
    assert "-o yaml` / `-o json`" in t and not re.search(r"get secret\S* .*-o (yaml|json)", "\n".join(code_lines(t))), "不读 Secret 取值"
    # 服务间 readyz：clusterIP 与端口来自清单，覆盖全部有 clusterIP 的 Service
    svc = set(re.findall(r"clusterIP: (10\.96\.100\.\d+), ports: \[\{port: (\d+),", K8S))
    urls = set(re.findall(r"http://(10\.96\.100\.\d+):(\d+)/readyz", t))
    assert urls == svc, sorted(urls ^ svc)
    # 只用仓库里出现过的网段 / 地址（不写真实地址）
    ip_corpus = K8S + "\n".join(TF.values()) + (DEPLOY / "config" / "README.md").read_text(encoding="utf-8")
    for ip in set(re.findall(r"\b\d{1,3}(?:\.\d{1,3}){3}(?:/\d+)?\b", t)):
        assert ip in ip_corpus, ip


def test_first_deploy_flags_metrics_alerts_and_roles_exist(flags):
    t = first()
    # 开关矩阵：每个 pending 项都在第 5 节表里，并列出依赖它的每个 id；保持关的 id 都写明
    section = t[t.index("\n## 5. "):t.index("\n## 6. ")]
    items = [*flags["subjects"], *flags["features"]]
    pending: dict[str, set[str]] = {}
    for it in items:
        for p in it.get("pending", []):
            pending.setdefault(p, set()).add(it["id"])
    assert set(pending) == {"migration_0058", "migration_0059", "migration_0060", "migration_0064", "migration_0065", "migration_0066", "signed_content",
                            "model_provider", "human", "kms_instance"}
    for p, ids in pending.items():
        row = re.search(rf"^\| `{p}` \|([^\n]*)$", section, re.M)
        assert row, p
        cell = row.group(1).split("|")[0]
        assert set(re.findall(r"`([a-z_0-9]+)`", cell)) == ids, (p, ids)
    for it in items:
        if it["state"] == "off" and not it.get("pending"):
            assert f"`{it['id']}`" in section, it["id"]
    # 指标名在登记清单里；数据库角色 / schema 名在 bootstrap 与迁移里
    import yaml
    inv = yaml.safe_load((DEPLOY / "observability" / "metrics-inventory.yaml").read_text(encoding="utf-8"))
    metrics = {m for ms in inv["services"].values() for m in ms}
    roles = (ROOT / "db" / "bootstrap" / "roles.sql").read_text(encoding="utf-8")
    m0009 = next((ROOT / "db" / "migrations").glob("0009_*.up.sql")).read_text(encoding="utf-8")
    for name in set(re.findall(r"\bstarbuddy_[a-z_]+\b", t)):
        assert name in metrics or f"CREATE ROLE {name} " in roles or name in m0009, name
    alerts = (DEPLOY / "observability" / "alerts.yaml").read_text(encoding="utf-8")
    for a in set(re.findall(r"\bStarbuddy[A-Za-z0-9]+\b", t)):
        assert f"alert: {a}\n" in alerts, a
    # 0058 的函数签名与迁移一致
    m0058 = next((ROOT / "db" / "migrations").glob("0058_*.up.sql")).read_text(encoding="utf-8")
    assert "platform.learning_meter_check(uuid, text, uuid, text)" in m0058 and "platform.learning_meter_check(uuid, text, uuid, text)" in t


def test_first_deploy_claim_template_step():
    """判断模板登记（手册 3.3 第 4 步）：登记语句的列与 0010 的建表一致、必填列都写到、状态为 approved；步骤在第 4 节部署之前。"""
    t = first()
    step = t[t.index("4. **判断模板登记**"):t.index("5. 收尾：`unset PRIMARY_DSN`")]
    assert t.index("4. **判断模板登记**") < t.index("\n## 4. "), "模板登记在第 4 节部署之前"
    ddl = (ROOT / "db" / "migrations" / "0010_insight__claim_ledger.up.sql").read_text(encoding="utf-8")
    table = re.search(r"CREATE TABLE insight\.claim_template \((.*?)\n\);", ddl, re.S).group(1)
    cols = set(re.findall(r"^  ([a-z_]+)\s", table, re.M))
    required = {c for c in cols if re.search(rf"^  {c}\s[^\n]*NOT NULL(?![^\n]*DEFAULT)", table, re.M)}
    m = re.search(r"INSERT INTO insight\.claim_template \(([^)]*)\)\s*VALUES \((.*?)\);", step, re.S)
    assert m, "手册给出登记语句"
    written = [c.strip() for c in m.group(1).split(",")]
    assert set(written) <= cols, sorted(set(written) - cols)
    assert required <= set(written), sorted(required - set(written))
    assert "'approved'" in m.group(2)
    # 0010 的 CHECK：approved 必须带审核人与审核时间
    assert {"reviewed_by", "reviewed_at"} <= set(written)
    # 五个模板引用：与签字配置骨架的模板位一致
    claims = json.loads((DEPLOY / "signed-config" / "claims.skeleton.json").read_text(encoding="utf-8"))
    sie03 = json.loads((DEPLOY / "signed-config" / "sie03.skeleton.json").read_text(encoding="utf-8"))
    for cat in claims["templates"]:
        assert f"`templates.{cat}`" in step, cat
    for cat in sie03["exam"]["templates"]:
        assert f"`exam.templates.{cat}`" in step, cat
    lexicon = "docs/design/sie/sie_lexicon.py"
    assert lexicon in step and (ROOT / lexicon).is_file()
    assert "services/bff/config/shell.json" in step and (ROOT / "services" / "bff" / "config" / "shell.json").is_file()


def test_math_content_release_commands_exist():
    """数学开题手册：引用的脚本、参数、文件都真实存在；取快照与导出用同一个标签；上线前再核对一次"""
    t = text("math-content-release.md")
    root = DEPLOY.parent
    for p in ("tools/kge-import/src/teacher/main.ts", "services/learning/review_console/admission_snapshot.sql", "adapters/aya/content/pack.json",
              "docs/gates/real-household-checklist.md", "specs/math-content-opening/spec.md"):
        assert p.split("/")[-1] in t and (root / p).is_file(), p
    scripts = (root / "adapters/aya/package.json").read_text(encoding="utf-8")
    for s in re.findall(r"npm run (?:-s )?([a-z:-]+)", t):
        assert f'"{s}"' in scripts, s
    cli = (root / "services/learning/review_console/admission_export.py").read_text(encoding="utf-8")
    runs = [x for x in t.splitlines() if "review_console.admission_export" in x]
    assert [re.search(r"admission_export (\w+)", x).group(1) for x in runs] == ["export", "verify"]
    for x in runs:
        assert "--snapshot <快照文件> --target-label staging" in x
        assert all(f'"{f}"' in cli for f in re.findall(r"--[a-z-]+", x)), x
    teacher = (root / "tools/kge-import/src/teacher/main.ts").read_text(encoding="utf-8")
    for f in ("import.sql", "tags.sql", "bind-content.sql", "summary.md"):
        assert f in t and f'"{f}"' in teacher, f
    order = [t.index(x) for x in ("/aya-register.sql\npsql", "/import.sql\n", "/tags.sql\n", "## 3. 发布地图", "/bind-content.sql\n", "## 5. 签准入", "## 6. 取准入快照")]
    assert order == sorted(order)
    # psql 一律出错即停；取快照的命令加 -q -At，输出才是一份干净的 JSON
    assert all("ON_ERROR_STOP=1" in x for x in t.splitlines() if x.startswith("psql") and " -f " in x)
    assert "-X -q -At -v ON_ERROR_STOP=1 -f services/learning/review_console/admission_snapshot.sql" in t
    assert "部署之前重新取一次快照" in t and "24 小时内有效" in t
