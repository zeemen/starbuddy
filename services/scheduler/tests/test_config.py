"""时间表配置的加载与校验：缺省配置与 spec 默认设计第 3 条逐项一致；身份决定子进程模块、变量前缀与可调用的子命令，配置改不了。"""
from __future__ import annotations

import copy

import pytest
import yaml

from scheduler.config import (DEFAULT_SCHEDULE, IDENTITIES, ConfigError, Identity, command_env_ok, env_name_ok, is_url_name,
                              load_config, matched_name_ok, parse_config)

DOC = yaml.safe_load(DEFAULT_SCHEDULE.read_text(encoding="utf-8"))
LEARNING_VARS = ("INSIGHT_LEARNING_URL", "INSIGHT_LEARNING_TOKEN")


def test_default_schedule_matches_spec():
    cfg = load_config()
    assert cfg.synthetic is True and cfg.signed is False
    got = {n: (j.schedule.text, j.identity.name, j.module, j.args[0]) for n, j in cfg.jobs.items()}
    assert got == {
        "meter-expire": ("every 5m", "scheduler", "insight.scheduled", "meter-expire"),
        "meter-renew": ("hourly :07", "scheduler", "insight.scheduled", "meter-renew"),
        "erasures": ("hourly :17", "scheduler", "insight.scheduled", "erasures"),
        "freeze": ("hourly :01", "scheduler", "insight.scheduled", "freeze"),
        "sweep": ("daily 02:30", "insight", "insight.jobs", "sweep"),
        "mastery-sweep": ("daily 02:30", "learning", "learning.jobs", "mastery-sweep"),
        "claims-sync": ("hourly :47", "insight", "insight.jobs", "sync"),
        "review-replace": ("every 10m", "learning", "learning.jobs", "review-replace"),
        "expire-affairs": ("daily 02:30", "kge", "review_console", "expire-affairs"),
        "spot-check": ("daily 02:30", "scheduler", "insight.scheduled", "spot-check"),
        "metrics": ("daily 03:20", "insight", "insight.jobs", "metrics"),
        "predict": ("daily 23:20", "insight", "insight.jobs", "predict"),
        "reconcile": ("hourly :31", "insight", "insight.jobs", "reconcile"),
        "triggers": ("daily 04:50", "insight", "insight.jobs", "triggers"),
        "disputes": ("daily 02:40", "insight", "insight.jobs", "disputes"),
        "weekly": ("weekly mon 03:00", "insight", "insight.jobs", "weekly"),
        "model-call-purge": ("daily 04:10", "scheduler", "insight.scheduled", "model-call-purge"),
        "partition-ensure": ("daily 03:10", "scheduler", "insight.scheduled", "partition-ensure"),
        "retention-purge": ("daily 03:40", "scheduler", "insight.scheduled", "retention-purge"),
    }
    # 分区续建与保留期清理（0062、0063，specs/plt23-data-maintenance）：调度器身份、不补跑；合成时间表里的默认值，签字后才在 staging 启用
    for name, args in (("partition-ensure", ("partition-ensure",)), ("retention-purge", ("retention-purge", "--batch", "1000"))):
        assert cfg.jobs[name].args == args and cfg.jobs[name].extra_env == () and cfg.jobs[name].catch_up is False
        assert "待人签字" in DOC["jobs"][name]["$comment"]
    assert "0062" in DOC["jobs"]["partition-ensure"]["$comment"] and "0063" in DOC["jobs"]["retention-purge"]["$comment"]
    # 模型调用记录留存删除（0060，specs/plt-model-call-log）：调度器身份、每批 1000、不补跑；合成时间表里的默认值，签字后才在 staging 启用
    p = cfg.jobs["model-call-purge"]
    assert p.args == ("model-call-purge", "--batch", "1000") and p.extra_env == () and p.catch_up is False
    assert "待人签字" in DOC["jobs"]["model-call-purge"]["$comment"] and "0060" in DOC["jobs"]["model-call-purge"]["$comment"]
    # 中圈指标静默重算（SIE-05）：insight 身份、全部学生、只带判断策略变量，不补跑
    m = cfg.jobs["metrics"]
    # 定时作业暂不重算学习持续性（与迁移 0025 的关系待人确认）：参数校验放行这组参数
    assert m.args == ("metrics", "--all", "--skip", "persistence") and m.extra_env == ("INSIGHT_POLICY",) and m.catch_up is False
    assert m.required_env == ("INSIGHT_ENV", "INSIGHT_DATABASE_URL")
    assert "待人确认" in DOC["jobs"]["metrics"]["$comment"] and "0025" in DOC["jobs"]["metrics"]["$comment"]
    # 判断生成（specs/t3b-formal-mode-gaps）：insight 身份、全部学生、只带判断策略变量，不补跑；频率待人签字
    cs = cfg.jobs["claims-sync"]
    assert cs.args == ("sync", "--all") and cs.extra_env == ("INSIGHT_POLICY",) and cs.catch_up is False
    assert cs.required_env == ("INSIGHT_ENV", "INSIGHT_DATABASE_URL") and "待人签字" in DOC["jobs"]["claims-sync"]["$comment"]
    # 考试预测（specs/sie-exam-predict-trigger）：insight 身份、全部学生、只带 SIE-03 配置变量，不补跑；频率待人签字
    pr = cfg.jobs["predict"]
    assert pr.args == ("predict", "--all") and pr.extra_env == ("INSIGHT_SIE03",) and pr.catch_up is False
    assert pr.required_env == ("INSIGHT_ENV", "INSIGHT_DATABASE_URL") and "待人签字" in DOC["jobs"]["predict"]["$comment"]
    # 考后对账（specs/sie-exam-reconcile-trigger）：同上，insight 身份、全部学生、只带 SIE-03 配置变量，不补跑；频率待人签字
    rc = cfg.jobs["reconcile"]
    assert rc.args == ("reconcile", "--all") and rc.extra_env == ("INSIGHT_SIE03",) and rc.catch_up is False
    assert rc.required_env == ("INSIGHT_ENV", "INSIGHT_DATABASE_URL") and "待人签字" in DOC["jobs"]["reconcile"]["$comment"]
    # 触发规则评估（specs/sie-triggers-evaluate-job）：同上，只写建议、不下发；频率待人签字
    tr = cfg.jobs["triggers"]
    assert tr.args == ("triggers", "--all") and tr.extra_env == ("INSIGHT_SIE03",) and tr.catch_up is False
    assert tr.required_env == ("INSIGHT_ENV", "INSIGHT_DATABASE_URL") and "待人签字" in DOC["jobs"]["triggers"]["$comment"]
    # 异议定时清理（specs/sie-dispute-sweep-job）：带 SIE-03 配置变量与学习服务的地址、令牌（specs/profile-page-weekly-compile 第六节 2：
    # 设了就撤“那次只是失误”的练习）、不补跑；频率待人签字
    dp = cfg.jobs["disputes"]
    assert dp.args == ("disputes",) and dp.extra_env == ("INSIGHT_SIE03",) + LEARNING_VARS and dp.catch_up is False
    assert dp.required_env == ("INSIGHT_ENV", "INSIGHT_DATABASE_URL") and "待人签字" in DOC["jobs"]["disputes"]["$comment"]
    # 周报（specs/profile-page-weekly-compile）：三份周报配置之外声明学习服务的地址与令牌（设了就在周报前编译学情档案页）
    wk = cfg.jobs["weekly"]
    assert wk.args == ("weekly",) and wk.catch_up is True
    assert wk.extra_env == ("INSIGHT_POLICY", "INSIGHT_WEEKLY_POLICY", "INSIGHT_WEEKLY_CHECK") + LEARNING_VARS
    # 学习服务的令牌只给这两个任务（别的任务的子进程拿不到）
    assert {n for n, j in cfg.jobs.items() if set(LEARNING_VARS) & set(j.extra_env)} == {"weekly", "disputes"}
    assert all(j.timeout_seconds == 600 for j in cfg.jobs.values())  # 任务级超时默认 10 分钟
    assert cfg.jobs["mastery-sweep"].extra_env == ("LEARNING_MASTERY_CONFIG_*",)
    # 复核结案后写出判分（specs/review-replace-schedule）：learning 身份、不带 --since 与 --subject（全量、三科）、不补跑；
    # 与掌握对账读同一组掌握配置变量（specs/review-replace-mastery：写出后立即重算）
    rr = cfg.jobs["review-replace"]
    assert rr.args == ("review-replace",) and rr.extra_env == ("LEARNING_MASTERY_CONFIG_*",) and rr.catch_up is False
    assert rr.extra_env == cfg.jobs["mastery-sweep"].extra_env
    assert rr.required_env == ("LEARNING_ENV", "LEARNING_DATABASE_URL")
    assert "待人签字" in DOC["jobs"]["review-replace"]["$comment"]
    sc = cfg.jobs["spot-check"].args
    assert sc[sc.index("--ratio") + 1] == "0.1" and "echo" not in sc


def bad(mut) -> None:
    doc = copy.deepcopy(DOC)
    mut(doc)
    with pytest.raises(ConfigError):
        parse_config(doc)


@pytest.mark.parametrize("mut", [
    lambda d: d.update(timezone="UTC"),
    lambda d: d.update(schema_version="starbuddy-schedule/9"),
    lambda d: d.update(extra=1),
    lambda d: d.pop("signed_by"),
    lambda d: d.update(synthetic="yes"),
    lambda d: d.update(jobs={}),
    lambda d: d["jobs"].update({"Bad Name": d["jobs"]["sweep"]}),
    lambda d: d["jobs"]["sweep"].update(identity="root"),
    lambda d: d["jobs"]["sweep"].update(schedule="monthly 1 03:00"),
    lambda d: d["jobs"]["claims-sync"].update(identity="scheduler"),             # 判断生成只授 insight 身份
    lambda d: d["jobs"]["claims-sync"].update(identity="learning"),
    lambda d: d["jobs"]["claims-sync"].update(catch_up=True),
    lambda d: d["jobs"]["claims-sync"].update(env=["INSIGHT_POLICY", "INSIGHT_LEARNING_TOKEN"]),
    lambda d: d["jobs"]["claims-sync"].update(args=["sync", "--all; rm"]),
    lambda d: d["jobs"]["metrics"].update(args=["admission-recompute"]),
    lambda d: d["jobs"]["metrics"].update(identity="scheduler"),                 # 指标重算只授 insight 身份
    lambda d: d["jobs"]["model-call-purge"].update(identity="insight"),          # 调用记录留存删除只授调度器身份（0060）
    lambda d: d["jobs"]["model-call-purge"].update(identity="learning"),
    lambda d: d["jobs"]["model-call-purge"].update(catch_up=True),
    lambda d: d["jobs"]["model-call-purge"].update(args=["model-call-purge", "--batch", "1000; rm"]),
    lambda d: d["jobs"]["partition-ensure"].update(identity="insight"),          # 分区续建只授调度器身份（0062）
    lambda d: d["jobs"]["partition-ensure"].update(identity="kge"),
    lambda d: d["jobs"]["retention-purge"].update(identity="learning"),          # 保留期清理只授调度器身份（0063）
    lambda d: d["jobs"]["retention-purge"].update(catch_up=True),
    lambda d: d["jobs"]["retention-purge"].update(args=["retention-purge", "--batch", "1000 && x"]),
    lambda d: d["jobs"]["metrics"].update(identity="learning"),
    lambda d: d["jobs"]["predict"].update(identity="scheduler"),                 # 考试预测只授 insight 身份
    lambda d: d["jobs"]["predict"].update(identity="learning"),
    lambda d: d["jobs"]["predict"].update(catch_up=True),
    lambda d: d["jobs"]["predict"].update(env=["INSIGHT_SIE03_X"]),
    lambda d: d["jobs"]["predict"].update(args=["predict", "--all", "--limit", "1; rm"]),
    lambda d: d["jobs"]["reconcile"].update(identity="scheduler"),               # 考后对账只授 insight 身份
    lambda d: d["jobs"]["reconcile"].update(identity="learning"),
    lambda d: d["jobs"]["reconcile"].update(catch_up=True),
    lambda d: d["jobs"]["reconcile"].update(env=["INSIGHT_POLICY_X"]),
    lambda d: d["jobs"]["reconcile"].update(args=["reconcile", "--all", "--limit", "1; rm"]),
    lambda d: d["jobs"]["triggers"].update(identity="scheduler"),                # 触发规则评估只授 insight 身份
    lambda d: d["jobs"]["triggers"].update(catch_up=True),
    lambda d: d["jobs"]["triggers"].update(env=["INSIGHT_SIE03_X"]),
    lambda d: d["jobs"]["triggers"].update(args=["triggers", "--all", "--limit", "1; rm"]),
    lambda d: d["jobs"]["disputes"].update(identity="scheduler"),                # 异议定时清理只授 insight 身份
    lambda d: d["jobs"]["disputes"].update(catch_up=True),
    lambda d: d["jobs"]["disputes"].update(env=["INSIGHT_LEARNING_TOKEN_X"]),    # 学习服务令牌与地址只收这两个精确名
    lambda d: d["jobs"]["disputes"].update(env=["INSIGHT_LEARNING_*"]),
    lambda d: d["jobs"]["weekly"].update(env=["INSIGHT_LEARNING_DATABASE_URL"]),
    lambda d: d["jobs"]["metrics"].update(env=["LEARNING_INSIGHT_CLIENT_TOKEN"]),  # 学习服务那一侧的令牌不在 insight 身份的白名单里
    lambda d: d["jobs"]["review-replace"].update(env=["INSIGHT_LEARNING_URL"]),   # 学习服务地址只在 insight 身份的白名单里
    # 安全审查 S2：学习服务的地址与令牌只许 weekly、disputes 声明，insight 身份的其他子命令声明一律拒
    lambda d: d["jobs"]["sweep"].update(env=["INSIGHT_POLICY", "INSIGHT_LEARNING_URL"]),
    lambda d: d["jobs"]["sweep"].update(env=["INSIGHT_LEARNING_TOKEN"]),
    lambda d: d["jobs"]["metrics"].update(env=["INSIGHT_POLICY", "INSIGHT_LEARNING_URL", "INSIGHT_LEARNING_TOKEN"]),
    lambda d: d["jobs"]["predict"].update(env=["INSIGHT_SIE03", "INSIGHT_LEARNING_TOKEN"]),
    lambda d: d["jobs"]["reconcile"].update(env=["INSIGHT_LEARNING_URL"]),
    lambda d: d["jobs"]["triggers"].update(env=["INSIGHT_SIE03", "INSIGHT_LEARNING_TOKEN"]),
    lambda d: d["jobs"]["disputes"].update(args=["disputes", "--limit", "1; rm"]),
    lambda d: d["jobs"]["metrics"].update(catch_up=True),                        # 只有周报可以启动补跑
    lambda d: d["jobs"]["metrics"].update(env=["INSIGHT_DATABASE_URL"]),
    lambda d: d["jobs"]["metrics"].update(args=["metrics", "--student", "x; rm"]),
    lambda d: d["jobs"]["metrics"].update(args=["metrics", "--all", "--skip", "persistence; rm"]),
    lambda d: d["jobs"]["expire-affairs"].update(args=["serve", "--port", "1"]), # 审核台后端不能由调度器起
    lambda d: d["jobs"]["mastery-sweep"].update(args=["admission-recompute"]),
    lambda d: d["jobs"]["review-replace"].update(args=["admission-recompute"]),    # 放行 review-replace 不等于放行准入重算
    lambda d: d["jobs"]["review-replace"].update(identity="scheduler"),          # 只授 learning 身份
    lambda d: d["jobs"]["review-replace"].update(identity="insight"),
    lambda d: d["jobs"]["review-replace"].update(catch_up=True),
    lambda d: d["jobs"]["review-replace"].update(env=["LEARNING_ADAPTER_*"]),
    lambda d: d["jobs"]["review-replace"].update(args=["review-replace", "--since", "x; rm"]),
    lambda d: d["jobs"]["meter-expire"].update(identity="insight"),              # 计量函数只授调度器身份：换身份即子命令不匹配
    lambda d: d["jobs"]["sweep"].update(args=["sweep", "--limit", "1; rm"]),
    lambda d: d["jobs"]["sweep"].update(args=[]),
    lambda d: d["jobs"]["sweep"].update(args=["sweep", 5]),
    lambda d: d["jobs"]["sweep"].update(env=["SCHEDULER_DATABASE_URL"]),          # 别的身份的连接串
    lambda d: d["jobs"]["sweep"].update(env=["INSIGHT_TOKEN_BFF"]),               # 凭据字样
    lambda d: d["jobs"]["sweep"].update(env=["INSIGHT_*"]),                       # 只有前缀的通配
    lambda d: d["jobs"]["sweep"].update(env=["PYTHONPATH"]),
    lambda d: d["jobs"]["sweep"].update(env=["INSIGHT_LEARNING_DSN"]),            # 连接串类名字（不是登记的服务地址）
    lambda d: d["jobs"]["sweep"].update(env=["INSIGHT_EXTRA"]),                   # 带前缀但不在白名单
    lambda d: d["jobs"]["expire-affairs"].update(env=["REVIEW_CONSOLE_REVIEW_DATABASE_URL"]),
    lambda d: d["jobs"]["expire-affairs"].update(env=["REVIEW_CONSOLE_R*"]),
    lambda d: d["jobs"]["mastery-sweep"].update(env=["LEARNING_ADAPTER_*"]),
    lambda d: d["jobs"]["sweep"].update(timeout_seconds=0),
    lambda d: d["jobs"]["sweep"].update(timeout_seconds=7200),
    lambda d: d["jobs"]["sweep"].update(timeout_seconds=True),
    lambda d: d["jobs"]["sweep"].update(module="os"),                              # 模块由身份决定，配置里不能写
    lambda d: d["jobs"]["sweep"].pop("schedule"),
])
def test_rejects(mut):
    bad(mut)


def test_identity_table_is_fixed():
    assert {i.name: (i.service, i.module, i.env_var, i.url_var, i.extra_names, i.extra_prefixes, i.refused_exits)
            for i in IDENTITIES.values()} == {
        "scheduler": ("insight", "insight.scheduled", "SCHEDULER_ENV", "SCHEDULER_DATABASE_URL", frozenset(), (), frozenset({2})),
        "insight": ("insight", "insight.jobs", "INSIGHT_ENV", "INSIGHT_DATABASE_URL",
                    frozenset({"INSIGHT_POLICY", "INSIGHT_WEEKLY_POLICY", "INSIGHT_WEEKLY_CHECK", "INSIGHT_SIE03", *LEARNING_VARS}), (),
                    frozenset({2})),
        "learning": ("learning", "learning.jobs", "LEARNING_ENV", "LEARNING_DATABASE_URL", frozenset(), ("LEARNING_MASTERY_CONFIG_",),
                     frozenset({2})),
        "kge": ("learning", "review_console", "REVIEW_CONSOLE_ENV", "REVIEW_CONSOLE_KGE_DATABASE_URL", frozenset(), (), frozenset({1, 2})),
    }
    # 子命令按身份固定：insight 放行 sweep、weekly、中圈指标 metrics（SIE-05）、考试预测 predict、考后对账 reconcile、触发规则评估 triggers 与异议定时清理 disputes、判断生成 sync（specs/t3b-formal-mode-gaps）；admission-recompute、serve 等仍不放行
    assert {i.name: i.commands for i in IDENTITIES.values()} == {
        "scheduler": frozenset({"meter-expire", "meter-renew", "erasures", "freeze", "spot-check", "model-call-purge",
                                "partition-ensure", "retention-purge"}),
        "insight": frozenset({"sync", "sweep", "weekly", "metrics", "predict", "reconcile", "triggers", "disputes"}),
        "learning": frozenset({"mastery-sweep", "review-replace"}),
        "kge": frozenset({"expire-affairs"}),
    }
    # 白名单里没有连接串类名字：以 _URL 结尾的只有登记的服务地址（insight 身份的学习服务地址，specs/profile-page-weekly-compile）
    assert {i.name: i.service_urls for i in IDENTITIES.values() if i.service_urls} == {"insight": frozenset({"INSIGHT_LEARNING_URL"})}
    for i in IDENTITIES.values():
        assert {n for n in i.extra_names if is_url_name(n)} == i.service_urls and not any(is_url_name(p) for p in i.extra_prefixes)


def test_learning_vars_limited_to_weekly_and_disputes():
    """安全审查 S2：子命令限定登记在身份表里（签字时间表也经 parse_config 解析，同样受限）；weekly、disputes 可以声明，别的不行"""
    ins = IDENTITIES["insight"]
    assert dict(ins.command_extras) == {"INSIGHT_LEARNING_URL": frozenset({"weekly", "disputes"}),
                                        "INSIGHT_LEARNING_TOKEN": frozenset({"weekly", "disputes"})}
    assert all(not i.command_extras for n, i in IDENTITIES.items() if n != "insight")
    for cmd in sorted(ins.commands):
        for var in ("INSIGHT_LEARNING_URL", "INSIGHT_LEARNING_TOKEN"):
            assert command_env_ok(ins, cmd, var) is (cmd in ("weekly", "disputes"))
        assert command_env_ok(ins, cmd, "INSIGHT_POLICY")                # 没登记的变量不受子命令限定
    doc = copy.deepcopy(DOC)
    doc["jobs"]["weekly-again"] = {**copy.deepcopy(DOC["jobs"]["weekly"]), "catch_up": False}
    assert parse_config(doc).jobs["weekly-again"].extra_env[-2:] == ("INSIGHT_LEARNING_URL", "INSIGHT_LEARNING_TOKEN")


@pytest.mark.parametrize("extras", [{"X_OTHER": frozenset({"sweep"})}, {"X_POLICY": frozenset({"weekly"})}])
def test_command_extras_must_be_whitelisted_and_known_commands(extras):
    with pytest.raises(ConfigError):
        Identity("x", "insight", "insight.jobs", "X_ENV", "X_DATABASE_URL", frozenset({"sweep"}),
                 extra_names=frozenset({"X_POLICY"}), command_extras=extras)
    Identity("x", "insight", "insight.jobs", "X_ENV", "X_DATABASE_URL", frozenset({"sweep"}),
             extra_names=frozenset({"X_POLICY"}), command_extras={"X_POLICY": frozenset({"sweep"})})


@pytest.mark.parametrize("names", [frozenset({"X_DATABASE_URL"}), frozenset({"X_DSN"}), frozenset({"X_SERVICE_URL"})])
def test_service_urls_must_be_whitelisted_non_dsn(names):
    """服务地址变量必须也在白名单里，且不能是数据库连接串类名字（_DATABASE_URL / _DSN）"""
    with pytest.raises(ConfigError):
        Identity("x", "insight", "insight.jobs", "X_ENV", "X_DATABASE_URL", frozenset({"sweep"}),
                 extra_names=frozenset({"X_POLICY"}) | (names - {"X_SERVICE_URL"}), service_urls=names)
    ok = Identity("x", "insight", "insight.jobs", "X_ENV", "X_DATABASE_URL", frozenset({"sweep"}),
                  extra_names=frozenset({"X_SERVICE_URL"}), service_urls=frozenset({"X_SERVICE_URL"}))
    assert env_name_ok(ok, "X_SERVICE_URL") and not env_name_ok(ok, "X_OTHER_URL")


@pytest.mark.parametrize("identity, name, ok", [
    ("learning", "LEARNING_MASTERY_CONFIG_*", True), ("learning", "LEARNING_*", False), ("learning", "LEARNING_ADAPTER_*", False),
    ("kge", "REVIEW_CONSOLE_R*", False), ("kge", "REVIEW_CONSOLE_REVIEW_DATABASE_URL", False), ("insight", "INSIGHT_LEARNING_URL", True),
    ("insight", "INSIGHT_LEARNING_TOKEN", True), ("learning", "INSIGHT_LEARNING_URL", False), ("scheduler", "INSIGHT_LEARNING_TOKEN", False),
    ("insight", "INSIGHT_LEARNING_DATABASE_URL", False), ("insight", "INSIGHT_TOKEN_BFF", False),
    ("insight", "INSIGHT_POLICY", True), ("insight", "INSIGHT_DATABASE_URL", False), ("scheduler", "SCHEDULER_ENV", False),
])
def test_env_whitelist(identity, name, ok):
    assert env_name_ok(IDENTITIES[identity], name) is ok


@pytest.mark.parametrize("name, ok", [("LEARNING_MASTERY_CONFIG_AYA", True), ("LEARNING_MASTERY_CONFIG_DATABASE_URL", False),
                                      ("LEARNING_MASTERY_CONFIG_X_URL", False), ("LEARNING_MASTERY_CONFIG_X_DSN", False),
                                      ("LEARNING_MASTERY_CONFIG_SECRET", False), ("LEARNING_MASTERY_CONFIG_", False),
                                      ("LEARNING_ADAPTER_AYA", False), ("LEARNING_MASTERY_CONFIG_aya", False)])
def test_wildcard_matches(name, ok):
    assert matched_name_ok(IDENTITIES["learning"], "LEARNING_MASTERY_CONFIG_", name) is ok
    assert matched_name_ok(IDENTITIES["insight"], "LEARNING_MASTERY_CONFIG_", name) is False   # 别的身份没登记这个前缀


def test_catch_up_only_for_weekly():
    assert load_config().jobs["weekly"].catch_up is True
    bad(lambda d: d["jobs"]["sweep"].update(catch_up=True))
    bad(lambda d: d["jobs"]["meter-expire"].update(catch_up=True))
    bad(lambda d: d["jobs"]["weekly"].update(catch_up="yes"))


def test_signed_only_when_not_synthetic():
    doc = copy.deepcopy(DOC)
    doc.update(signed_by="someone", signed_at="2026-10-12")
    assert parse_config(doc).signed is False
    doc["synthetic"] = False
    assert parse_config(doc).signed is True
