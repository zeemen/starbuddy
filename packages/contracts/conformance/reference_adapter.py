"""参考假适配器：按契约返回结果，可以扮演任何学科（spec 范围第 4 条）。

用途有两个：
1. 证明一致性测试与学科无关：同一套测试对它（扮演知行）和对阿鸦都能跑；
2. 变异测试：FAULTS 里每一种违约行为注入后，一致性测试都必须失败（mutation.py）。

只用标准库；只监听 127.0.0.1。题目、答案都是合成的（规则 8），与 fixtures/reference.yaml 对应。
"""
from __future__ import annotations

import copy
import hashlib
import hmac
import json
import sys
import threading
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "python"))
from starbuddy_contract.contract import CONTRACT_VERSION, plugin_contract  # noqa: E402

NS = uuid.UUID("7e5f0000-0000-4000-8000-00000000c0de")
RUBRIC = "ref-verifier@1.0.0"
# 合成题目：答案、陷阱答案对应的跨科大类、能力点、平台准入状态
ITEMS = {
    "REF-1": {"answer": "12", "trap": ("13", "computation_or_grammar"), "node": "REF-N1", "admission": "source_unverified"},
    "REF-2": {"answer": "ab", "trap": ("ba", "reading_the_question"), "node": "REF-N2", "admission": "admitted"},
    # 只给 generate_variation 用的同能力点已准入题（T03）：不参与判分用例
    "REF-3": {"answer": "cd", "trap": ("dc", "reading_the_question"), "node": "REF-N2", "admission": "admitted"},
    "REF-4": {"answer": "ef", "trap": ("fe", "reading_the_question"), "node": "REF-N2", "admission": "admitted"},
}
# teach 的合成讲解要点（夹具把它标成答案类秘密：讲解任何位置都不许写出来）
SOLUTION = {"REF-1": "3乘4得12", "REF-2": "先排a后排b"}
SECRET_CODE = "answer_key_ref_2"  # 夹具标注的秘密（编码形状，专门用来测泄露检查）

# 违约类型 → (说明, 必须由哪个测试发现)。mutation.py 会核对确实是这个测试失败，而不是碰巧被别的测试抓到
FAULTS = {
    "extra_field": ("结果里夹带自由文本字段", "test_case"),
    "dangling_id": ("维度引用不存在的证据 ID", "test_case"),
    "fabricated_text": ("把标准答案当成学生原文存进作答证据", "test_case"),
    "leak_secret": ("在编码字段里泄露夹具标注的秘密", "test_case"),
    "random_ids": ("证据 ID 每次随机，重试不幂等", "test_idempotency"),
    "no_conflict": ("同 key 不同请求体也照常返回 200", "test_idempotency"),
    "conflict_not_problem": ("409 错误体不是契约 Problem", "test_idempotency"),
    # 参考适配器六个方法都实现了：注入时把 report 声明为未实现，再对它返回 200
    "unimplemented_200": ("未实现的方法返回 200", "test_unimplemented_methods_are_refused"),
    "accepts_bad_request": ("不校验请求", "test_bad_requests_are_rejected"),
    "problem_echo": ("错误体回显学生作答", "test_bad_requests_are_rejected"),
    "ascii_echo": ("错误体用 \\uXXXX 转义回显学生作答", "test_bad_requests_are_rejected"),
    "bad_request_500": ("坏请求返回 500", "test_bad_requests_are_rejected"),
    "error_content_type": ("错误体的 content-type 不是 application/problem+json", "test_bad_requests_are_rejected"),
    "wrong_subject_node": ("能力点用了别的学科前缀", "test_case"),
    "unregistered_node": ("能力点没有在平台登记", "test_case"),
    "rubric_mismatch": ("结果的 rubric_version 与请求不一致", "test_case"),
    "looser_semantics": ("未准入的题目也声明 formal、不复核", "test_case"),
    "admission_looser": ("证据的准入状态比平台登记更松", "test_case"),
    "over_max": ("分数超过满分", "test_case"),
    "nan": ("置信度是 NaN", "test_case"),
    "wrong_verdict": ("判对判错颠倒", "test_case"),
    "wrong_category": ("错因的跨科大类错了", "test_case"),
    "drop_appeal_reason": ("申诉结果不标 student_appeal", "test_case"),
    "ignore_guessed": ("答对但自评猜的，不降权", "test_case"),
    "wrong_outcome": ("诊断观测一律 demonstrated", "test_case"),
    "bad_capabilities": ("能力声明的契约版本不对", "test_capabilities_match_contract"),
    "no_auth": ("不校验服务间令牌", "test_requires_service_credential"),
    "async_new_job_id": ("异步模式下，同 key 重试返回新的 job_id", "test_idempotency"),
    # v1.1 present_item（PLT-12）：只在契约 1.1.0 下有意义（mutation.py 按 FAULT_CONTRACT 设版本）
    "present_answer_field": ("题面结果夹带答案字段", "test_case"),
    "present_leaks_answer": ("题面内容里写出答案", "test_case"),
    "present_with_evidence": ("题面产生证据", "test_case"),
    "present_wrong_item": ("返回的不是请求的那道题", "test_case"),
    "present_accepts_usage": ("题面请求带计量 ID 也照常应答", "test_bad_requests_are_rejected"),
    "present_accepts_student": ("题面请求带学生 ID 也照常应答", "test_bad_requests_are_rejected"),
    "present_nondeterministic": ("同一道题两次取到的题面不一样", "test_idempotency"),
    # T03（specs/t03-conformance-other-methods）：plan、teach、generate_variation、report 的平台侧核对与泄露检查
    "plan_over_minutes": ("学习任务预计分钟超过 600", "test_case"),
    "plan_wrong_subject_node": ("学习任务的能力点用了别的学科前缀", "test_case"),
    "plan_unregistered_item": ("学习任务引用没有登记的题", "test_case"),
    "plan_looser_semantics": ("学习任务引用未准入的题却声明 formal、不复核", "test_case"),
    "plan_dangling_evidence": ("学习计划引用请求里没有的证据", "test_case"),
    "teach_hint_over": ("提示等级超过平台给的上限", "test_case"),
    "teach_wrong_item": ("讲解段落引用的不是请求的那道题", "test_case"),
    "teach_leaks_answer": ("讲解文本写出答案要点", "test_case"),
    "teach_echo_conversation": ("讲解原样回显学生的对话", "test_case"),
    "teach_leak_secret": ("讲解之外的编码字段泄露夹具标注的秘密", "test_case"),
    "variation_unadmitted": ("候选题在平台未准入", "test_case"),
    "variation_excluded": ("候选题是原题", "test_case"),
    "variation_over_count": ("候选条数超过请求的 count", "test_case"),
    "variation_duplicate": ("候选题重复", "test_case"),
    "report_dangling_evidence": ("报告引用请求里没有的证据", "test_case"),
    "report_unregistered_node": ("报告的能力点没有在平台登记", "test_case"),
    "report_looser_semantics": ("报告计入未准入的证据却声明 formal", "test_case"),
    "report_draft_no_review": ("报告带证据草稿却声明 formal、不复核", "test_case"),
    "report_leak_secret": ("报告的编码字段泄露夹具标注的秘密", "test_case"),
    # v1.1 草稿内追加 list_lessons（specs/lesson-catalog）：同样只在契约 1.1.0 下有意义
    "lessons_leak_script": ("目录条目夹带台词稿", "test_case"),
    "lessons_with_evidence": ("目录产生证据", "test_case"),
    "lessons_accepts_student": ("目录请求带学生 ID 也照常应答", "test_bad_requests_are_rejected"),
    "lessons_nondeterministic": ("同一内容版本两次取到的目录不一样", "test_idempotency"),
}
ASYNC_FAULTS = {"async_new_job_id"}  # 这些违约只在异步模式下有意义
# 只在某个契约版本下才有意义的违约 → 版本（mutation.py 只以这个版本运行一致性测试；不在这里的违约 0.9.0 与 1.0.0 两版都跑）
FAULT_CONTRACT = {f: "1.1.0" for f in FAULTS if f.startswith(("present_", "lessons_"))}
# 合成题面（规则 8）：与 ITEMS 同号；REF-1 是填空（题面里有公式），REF-2 是单选
PRESENT = {
    "REF-1": {"item_type": "fill_blank", "stem": [{"type": "paragraph", "runs": [
        {"type": "text", "text": "（合成题面）计算 "}, {"type": "math", "latex": "3\\times 4"}, {"type": "text", "text": "。"}]}],
        "answer_format": {"kind": "expression", "max_length": 200}},
    "REF-2": {"item_type": "single_choice", "stem": [{"type": "paragraph", "runs": [{"type": "text", "text": "（合成题面）选出正确的一项。"}]}],
              "options": [{"key": "A", "content": [{"type": "text", "text": "（合成）甲"}]},
                          {"key": "B", "content": [{"type": "text", "text": "（合成）乙"}]}],
              "answer_format": {"kind": "choice", "min_choices": 1, "max_choices": 1}},
}


SUBJECT_ROUTES = ("grade", "diagnose", "plan", "teach", "generate_variation", "report")
ASYNC_METHODS = ("grade", "diagnose")
UNIMPLEMENTED_PROBE = "report"  # unimplemented_200 注入时声明未实现的方法


def _known_refs(body: dict, subject: str) -> bool:
    """teach、generate_variation 请求里的题与能力点必须是本参考包里的（未知的按 400 拒绝，不猜）。"""
    for k in ("item_ref", "source_item_ref"):
        if k in body and (not body[k].startswith(f"{subject}:") or body[k].split(":", 1)[1] not in ITEMS):
            return False
    nodes = {it["node"] for it in ITEMS.values()}
    return "skill_node" not in body or (body["skill_node"].startswith(f"{subject}:") and body["skill_node"].split(":", 1)[1] in nodes)


def _problem(status: int, code: str, title: str, detail: str | None = None) -> dict:
    p = {"type": f"/problems/{code.lower()}", "title": title, "status": status, "code": code, "retryable": False}
    if detail:
        p["detail"] = detail[:500]
    return p


def _canonical(v) -> str:
    return json.dumps(v, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


class ReferenceAdapter:
    def __init__(self, subject: str, credential: str, fault: str | None = None, asynchronous: bool = False) -> None:
        if fault and fault not in FAULTS:
            raise ValueError(f"未知的违约类型 {fault}")
        self.subject, self.credential, self.fault = subject, credential, fault
        self.asynchronous = asynchronous or fault in ASYNC_FAULTS
        self.seen: dict[str, str] = {}
        self.jobs: dict[str, dict] = {}
        self.lock = threading.Lock()

    # ---------- 业务 ----------
    def _id(self, key: str, fp: str, label: str) -> str:
        if self.fault == "random_ids":
            return str(uuid.uuid4())
        return str(uuid.uuid5(NS, f"{key}|{fp}|{label}"))

    def _judge(self, item_id: str, text: str) -> tuple[str, list[str]]:
        it = ITEMS[item_id]
        if text == it["answer"]:
            verdict, cats = "correct", []
        elif text == it["trap"][0]:
            verdict, cats = "incorrect", ["knowledge" if self.fault == "wrong_category" else it["trap"][1]]
        elif text == "?":
            verdict, cats = "needs_review", []
        else:
            verdict, cats = "incorrect", []
        if self.fault == "wrong_verdict" and verdict in ("correct", "incorrect"):
            verdict = "incorrect" if verdict == "correct" else "correct"
        return verdict, cats

    def _evidence(self, key, fp, i, a):
        item_id = a["item_ref"].split(":", 1)[1]
        it = ITEMS[item_id]
        prefix = "wenli" if self.fault == "wrong_subject_node" and self.subject != "wenli" else self.subject
        node = "REF-N9" if self.fault == "unregistered_node" else it["node"]
        admission = "admitted" if self.fault == "admission_looser" else it["admission"]
        common = {"occurred_at": a["occurred_at"], "item_ref": a["item_ref"], "skill_node": f"{prefix}:{node}",
                  "admission": admission}
        text = it["answer"] if self.fault == "fabricated_text" else a["response"].get("text", "")
        resp = {"evidence_id": self._id(key, fp, f"{i}:r"), "kind": "response_text", **common, "payload": {"text": text}}
        if CONTRACT_VERSION != "0.9.0" and "attempt_id" in a:  # v1.0：作答类证据指回所属作答（评审 N3）
            resp["attempt_id"] = a["attempt_id"]
        trace = {"evidence_id": self._id(key, fp, f"{i}:t"), "kind": "verifier_trace", **common,
                 "payload": {"sampled_points": 0, "agreeing_points": 0, "reason_codes": []}}
        return resp, trace, it

    def _envelope(self, evidence, extra_reasons, confidence):
        admitted = all(e["admission"] == "admitted" for e in evidence) or self.fault == "looser_semantics"
        reasons = list(dict.fromkeys(([] if admitted else ["content_not_admitted"]) + extra_reasons))
        env = {"contract_version": CONTRACT_VERSION, "evidence": evidence, "evidence_ids": [e["evidence_id"] for e in evidence],
               "confidence": confidence, "source_version": f"verifier:{RUBRIC};items:ref-pack@1.0.0",
               "model_version": f"algo:{RUBRIC}", "human_review_required": bool(reasons),
               "semantics": "formal" if admitted else "practice"}
        if reasons:
            env["review_reasons"] = reasons
        return env

    def grade(self, body, key, fp):
        a = body["attempt"]
        resp, trace, it = self._evidence(key, fp, 0, a)
        verdict, cats = self._judge(a["item_ref"].split(":", 1)[1], a["response"].get("text", ""))
        score = {"correct": 1, "incorrect": 0}.get(verdict)
        reasons = []
        if verdict == "needs_review":
            reasons += ["verifier_boundary_case", "dimension_unavailable"]
        if body.get("appeal") and self.fault != "drop_appeal_reason":
            reasons.append("student_appeal")
        conf = 0.4 if verdict == "needs_review" else 1
        if self.fault == "nan":
            conf = float("nan")
        if self.fault == "over_max" and score is not None:
            score = 5
        dim_id = SECRET_CODE if self.fault == "leak_secret" else "answer"
        dim_ids = [resp["evidence_id"], trace["evidence_id"]] if self.fault != "dangling_id" else [str(uuid.uuid4())]
        result = {
            "verdict": verdict,
            "rubric_version": "ref-verifier@0.9.9" if self.fault == "rubric_mismatch" else body["rubric_version"],
            "score": {"total": score, "max_total": 1, "calibrated": False, **({"excluded_dimensions": [dim_id]} if score is None else {})},
            "dimensions": [{"dimension_id": dim_id, "score": score, "max_score": 1, "judged_by": "verifier", "subjective": False,
                            "rule_ref": RUBRIC, "confidence": conf, "evidence_ids": dim_ids}],
            "error_attributions": [{"skill_node": resp["skill_node"], "subject_category": "ref_trap", "cross_subject_category": c,
                                    "confidence": 0.8, "evidence_ids": [resp["evidence_id"]], "algorithm_version": "ref-attr@1.0.0"}
                                   for c in cats],
            "verifier": {"verifier_id": "ref-verifier", "version": "1.0.0",
                         "reason_codes": ["parse_failure"] if verdict == "needs_review" else []},
        }
        if self.fault == "extra_field":
            result["commentary"] = "做得很好"
        return {**self._envelope([resp, trace], reasons, conf), "result": result}

    def diagnose(self, body, key, fp):
        evidence, obs = [], []
        for i, a in enumerate(body["attempts"]):
            resp, trace, it = self._evidence(key, fp, i, a)
            verdict, _ = self._judge(a["item_ref"].split(":", 1)[1], a["response"].get("text", ""))
            outcome = {"correct": "demonstrated", "incorrect": "not_demonstrated"}.get(verdict, "inconclusive")
            if self.fault == "wrong_outcome":
                outcome = "demonstrated"
            guessed = a.get("self_report") == "guessed" and self.fault != "ignore_guessed"
            conf = 0.3 if guessed and verdict == "correct" else 1
            evidence += [resp, trace]
            obs.append({"skill_node": resp["skill_node"], "outcome": outcome, "confidence": conf,
                        "evidence_ids": [resp["evidence_id"], trace["evidence_id"]], "algorithm_version": "ref-diag@1.0.0"})
        return {**self._envelope(evidence, [], min(o["confidence"] for o in obs)),
                "model_version": "algo:ref-diag@1.0.0", "result": {"observations": obs, "error_attributions": []}}

    # ---------- T03：其余四个学科方法（合成、确定性；不判分，未准入内容只标 practice、不置复核） ----------
    def _plain(self, result, refs_items, evidence_ids=(), prior=None, model="ref-plain"):
        """四个方法共用的信封：所引题目与证据都已准入才是 formal（适配器只能比平台更严）。"""
        prior = prior or {}
        admitted = all(ITEMS[r.split(":", 1)[1]]["admission"] == "admitted" for r in refs_items if r.split(":", 1)[1] in ITEMS) \
            and all(prior.get(i) == "admitted" for i in evidence_ids)
        return {"contract_version": CONTRACT_VERSION, "result": result, "evidence_ids": list(evidence_ids), "confidence": 1,
                "source_version": f"algo:{model}@1.0.0;items:ref-pack@1.0.0", "model_version": f"algo:{model}@1.0.0",
                "human_review_required": False, "semantics": "formal" if admitted else "practice"}

    def plan(self, body, key, fp):
        """掌握状态没到迁移的能力点各排一个练习任务；没有掌握数据时排一个摸底任务。"""
        nodes = [m["skill_node"].split(":", 1)[1] for m in body.get("mastery", []) if m["state"] not in ("transfer", "retain")]
        if not body.get("mastery"):
            nodes = ["REF-N1"]
        tasks = []
        for i, n in enumerate(sorted(set(nodes))):
            items = [f"{self.subject}:{k}" for k, it in ITEMS.items() if it["node"] == n and k in ("REF-1", "REF-2")]
            if self.fault == "plan_unregistered_item":
                items.append(f"{self.subject}:REF-9")
            prefix = "wenli" if self.fault == "plan_wrong_subject_node" and self.subject != "wenli" else self.subject
            tasks.append({"task_id": self._id(key, fp, f"task:{n}"), "kind": "practice" if body.get("mastery") else "diagnose",
                          "skill_nodes": [f"{prefix}:{n}"], "item_refs": items, "priority": round(1 - i * 0.1, 2),
                          "estimated_minutes": 601 if self.fault == "plan_over_minutes" else 10, "rationale_code": "below_transfer"})
        env = self._plain({"tasks": tasks}, [r for t in tasks for r in t["item_refs"]], model="ref-plan")
        if self.fault == "plan_looser_semantics":
            env["semantics"] = "formal"
        if self.fault == "plan_dangling_evidence":
            env["evidence_ids"] = [self._id(key, fp, "dangling")]
        return env

    def teach(self, body, key, fp):
        """合成讲解：一段文字，带题时再附一段题目引用；提示等级取上限与 2 中较小的。"""
        ref = body.get("item_ref")
        text = "（合成讲解）先读题目条件，再列出已知量。"
        if self.fault == "teach_leaks_answer" and ref:
            text += SOLUTION[ref.split(":", 1)[1]]
        if self.fault == "teach_echo_conversation" and body.get("conversation"):
            text += body["conversation"][-1]["content"]
        segments = [{"type": "text", "text": text}]
        if ref:
            shown = f"{self.subject}:REF-2" if self.fault == "teach_wrong_item" and ref.endswith(":REF-1") else ref
            segments.append({"type": "item_ref", "item_ref": shown})
        level = min(body["allowed_hint_level"], 2)
        if self.fault == "teach_hint_over":
            level = body["allowed_hint_level"] + 1
        result = {"segments": segments, "hint_level_used": level, "ai_disclosure_shown": False, "referral_triggered": False}
        env = self._plain(result, [s["item_ref"] for s in segments if "item_ref" in s], model="ref-teach")
        if self.fault == "teach_leak_secret":
            env["model_version"] = f"algo:{SECRET_CODE}@1.0.0"
        return env

    def generate_variation(self, body, key, fp):
        """同能力点、平台已准入、不是原题也不在排除列表里的题，按编号取前 count 道。"""
        src = body.get("source_item_ref")
        node = ITEMS[src.split(":", 1)[1]]["node"] if src else body["skill_node"].split(":", 1)[1]
        excluded = set(body.get("exclude_item_refs", [])) | ({src} if src else set())
        picks = [f"{self.subject}:{k}" for k, it in sorted(ITEMS.items())
                 if it["node"] == node and it["admission"] == "admitted" and f"{self.subject}:{k}" not in excluded]
        picks = picks[: body["count"] + (1 if self.fault == "variation_over_count" else 0)]
        if self.fault == "variation_unadmitted":  # 平台登记为 source_unverified 的题，自报 admitted
            picks = [f"{self.subject}:REF-1"] + [r for r in picks if not r.endswith(":REF-1")][: body["count"] - 1]
        if self.fault == "variation_excluded" and src:
            picks = [src] + picks[: body["count"] - 1]
        if self.fault == "variation_duplicate" and picks:
            picks = [picks[0], picks[0]]
        cv = {"region": "nanjing", "exam_year": 2027, "grade": 9, "textbook_version": "ref-2024", "subject": self.subject,
              "content_version": "1.0.0"}
        cands = [{"item_ref": r, "admission": "admitted", "content_version": cv,
                  "match": {"same_skill_node": True, "same_error_category": False}} for r in picks]
        result = {"candidates": cands, **({} if cands else {"empty_reason": "no_admitted_candidate"})}
        return self._plain(result, picks, model="ref-variation")

    def report(self, body, key, fp):
        """按请求证据汇总：每个能力点的作答数与趋势；错因按跨科大类计数。只引用请求带来的证据。"""
        evidence = body.get("evidence", [])
        prior = {e["evidence_id"]: e["admission"] for e in evidence}
        counts: dict[str, int] = {}
        for e in evidence:
            if "skill_node" in e:
                counts[e["skill_node"]] = counts.get(e["skill_node"], 0) + (e["kind"] == "verifier_trace")
        if self.fault == "report_unregistered_node":
            counts[f"{self.subject}:REF-N9"] = 0
        summary = [{"skill_node": n, "trend": "new", "attempts": c} for n, c in sorted(counts.items())]
        dist: dict[str, int] = {}
        for a in body.get("error_attributions", []):
            dist[a["cross_subject_category"]] = dist.get(a["cross_subject_category"], 0) + 1
        result = {"skill_summary": summary,
                  "error_distribution": [{"cross_subject_category": c, "count": n} for c, n in sorted(dist.items())]}
        if self.fault == "report_leak_secret":
            result["highlight_codes"] = [SECRET_CODE]
        env = self._plain(result, [], [e["evidence_id"] for e in evidence], prior, model="ref-report")
        if self.fault == "report_dangling_evidence":
            env["evidence_ids"].append(self._id(key, fp, "dangling"))
        if self.fault == "report_looser_semantics":
            env["semantics"] = "formal"
        if self.fault == "report_draft_no_review":
            env["evidence"] = [{"evidence_id": self._id(key, fp, "draft"), "kind": "verifier_trace", "occurred_at": body["window"]["to"],
                                "item_ref": f"{self.subject}:REF-2", "skill_node": f"{self.subject}:REF-N2", "admission": "admitted",
                                "payload": {"sampled_points": 0, "agreeing_points": 0}}]
            env["semantics"] = "formal"
        return env

    def present_item(self, body, key, fp):
        """v1.1 题面（只读、同步）：按白名单从合成题面拼出结果；不产生证据。"""
        ref = body["item_ref"]
        item_id = ref.split(":", 1)[1]
        p = copy.deepcopy(PRESENT[item_id])
        result = {"item_ref": ref if self.fault != "present_wrong_item" else f"{self.subject}:REF-9",
                  "item_version": "ref-pack@1.0.0" if self.fault != "present_nondeterministic" else f"ref-pack@1.0.0-{uuid.uuid4().hex[:12]}", "item_type": p["item_type"], "content_state": "complete",
                  "stem": p["stem"], **({"options": p["options"]} if "options" in p else {}),
                  "answer_format": p["answer_format"], "license_state": "original"}
        if self.fault == "present_answer_field":
            result["answer"] = [ITEMS[item_id]["answer"]]
        if self.fault == "present_leaks_answer":
            result["stem"][0]["runs"].append({"type": "text", "text": ITEMS[item_id]["answer"]})
        admitted = ITEMS[item_id]["admission"] == "admitted"
        env = {"contract_version": CONTRACT_VERSION, "result": result, "evidence_ids": [], "confidence": 1,
               "source_version": "algo:ref-present@1.0.0;items:ref-pack@1.0.0", "model_version": "algo:ref-present@1.0.0",
               "human_review_required": False, "semantics": "formal" if admitted else "practice"}
        if self.fault == "present_with_evidence":
            env["evidence_ids"] = [self._id(key, fp, "present")]
        return env

    def list_lessons(self, body, key, fp):
        """v1.1 讲评课目录（只读、同步）：合成目录一节，只有引用、标题与步数；不产生证据。"""
        self.lesson_calls = getattr(self, "lesson_calls", 0) + 1
        entry = {"lesson_ref": {"lesson_id": "ref.lesson.n1", "lesson_version": "1.0.0"}, "skill_node": f"{self.subject}:REF-N1",
                 "item_ref": f"{self.subject}:REF-1", "title": "（合成）参考讲评课",
                 "step_count": 3 + (self.lesson_calls if self.fault == "lessons_nondeterministic" else 0)}
        if self.fault == "lessons_leak_script":
            entry["script"] = {"dsl_version": "0.3.0", "lines": [{"id": "l1", "role": "teacher", "text": "（合成台词）先看第一行。"}]}
        env = {"contract_version": CONTRACT_VERSION, "result": {"lessons": [entry]}, "evidence_ids": [], "confidence": 1,
               "source_version": "algo:ref-lesson-list@1.0.0;items:ref-lessons@1.0.0", "model_version": "algo:ref-lesson-list@1.0.0",
               "human_review_required": False, "semantics": "practice"}
        if self.fault == "lessons_with_evidence":
            env["evidence_ids"] = [self._id(key, fp, "lessons")]
        return env

    def capabilities(self):
        m = {k: {"implemented": False} for k in ("diagnose", "plan", "teach", "grade", "generate_variation", "report")}
        for name in SUBJECT_ROUTES:  # 契约 JobAccepted.method 只有 grade、diagnose：其余四个方法一律同步
            m[name] = {"implemented": True, "async": self.asynchronous and name in ASYNC_METHODS}
        if self.fault == "unimplemented_200":  # 六个方法都实现了，要测“未实现”就声明一个未实现（见 FAULTS 说明）
            m[UNIMPLEMENTED_PROBE] = {"implemented": False}
        if CONTRACT_VERSION == "1.1.0":  # v1.1 的能力声明逐一声明八个方法；题面与讲评课目录只读、同步
            m["present_item"] = {"implemented": True, "async": False}
            m["list_lessons"] = {"implemented": True, "async": False}
        return {"subject": self.subject, "adapter_version": "1.0.0",
                "contract_version": "0.8.0" if self.fault == "bad_capabilities" else CONTRACT_VERSION, "methods": m}

    # ---------- HTTP ----------
    def handle(self, verb: str, path: str, headers, raw: bytes) -> tuple[int, dict]:
        if self.fault != "no_auth":
            h = headers.get("authorization") or ""
            m = h[len("Bearer "):] if h.startswith("Bearer ") else ""
            if not m or not hmac.compare_digest(hashlib.sha256(m.encode()).digest(), hashlib.sha256(self.credential.encode()).digest()):
                return 401, _problem(401, "INVALID_REQUEST", "missing or invalid service token")
        if not path.startswith("/plugin/v0/"):
            return 404, _problem(404, "INVALID_REQUEST", "unknown route")
        name = path[len("/plugin/v0/"):]
        if verb == "GET" and name == "capabilities":
            return 200, self.capabilities()
        if verb == "GET" and name.startswith("jobs/"):
            job = self.jobs.get(name[len("jobs/"):])
            if not job:
                return 404, _problem(404, "JOB_NOT_FOUND", "no such job")
            return 200, job
        if verb != "POST":
            return 404, _problem(404, "INVALID_REQUEST", "unknown route")
        served = SUBJECT_ROUTES + (("present_item", "list_lessons") if CONTRACT_VERSION == "1.1.0" else ())
        if self.fault == "unimplemented_200":
            served = tuple(m for m in served if m != UNIMPLEMENTED_PROBE)
        if name not in served:
            if self.fault == "unimplemented_200":
                return 200, {}
            return 501, _problem(501, "METHOD_NOT_IMPLEMENTED", f"{name} is not implemented")
        try:
            body = json.loads(raw)
        except ValueError:
            return 400, _problem(400, "INVALID_REQUEST", "invalid JSON")
        if self.fault != "accepts_bad_request":
            schema = {"grade": "GradeRequest", "diagnose": "DiagnoseRequest", "plan": "PlanRequest", "teach": "TeachRequest",
                      "generate_variation": "GenerateVariationRequest", "report": "ReportRequest",
                      "present_item": "PresentItemRequest", "list_lessons": "ListLessonsRequest"}[name]
            checked = body
            lax = {"present_accepts_usage": "usage_id", "present_accepts_student": "student_ref",
                   "lessons_accepts_student": "student_ref"}.get(self.fault or "")
            if lax and isinstance(body, dict) and isinstance(body.get("context"), dict):
                checked = {**body, "context": {k: v for k, v in body["context"].items() if k != lax}}
            errs = plugin_contract().validate(schema, checked)
            if not errs and name == "present_item" and body["item_ref"].split(":", 1)[1] not in PRESENT:
                return 404, _problem(404, "ITEM_NOT_FOUND", "item_ref is not in the reference pack")
            if not errs and name in ("teach", "generate_variation") and not _known_refs(body, self.subject):
                return 400, _problem(400, "INVALID_REQUEST", "reference is not in the reference pack")
            if errs or body["context"]["subject"] != self.subject:
                attempts = [body["attempt"]] if "attempt" in body else body.get("attempts", [])
                text = next((a.get("response", {}).get("text") for a in attempts if a.get("response", {}).get("text")), "")
                detail = None
                if self.fault == "problem_echo":
                    detail = f"invalid answer: {text}"
                elif self.fault == "ascii_echo":
                    detail = f"invalid answer: {json.dumps(text)}"  # \uXXXX 转义
                if self.fault == "bad_request_500":
                    return 500, _problem(500, "INTERNAL", "internal error")
                return 400, _problem(400, "INVALID_REQUEST", "request does not match the contract", detail)
        ctx = body.get("context", {})
        key = ctx.get("idempotency_key", "")
        b = copy.deepcopy(body)
        b.get("context", {}).pop("request_id", None)
        fp = hashlib.sha256(_canonical(b).encode()).hexdigest()
        if name == "present_item":  # 只读：不进幂等缓存、不做冲突检测（PresentItemContext）
            return 200, self.present_item(body, key, fp)
        if name == "list_lessons":  # 同上（v1.1 草稿内追加，specs/lesson-catalog）
            return 200, self.list_lessons(body, key, fp)
        with self.lock:
            prev = self.seen.setdefault(f"{name}|{key}", fp)
        if prev != fp and self.fault != "no_conflict":
            if self.fault == "conflict_not_problem":
                return 409, {"error": "conflict"}
            return 409, _problem(409, "IDEMPOTENCY_CONFLICT", "idempotency_key was used with a different request body")
        result = {"grade": self.grade, "diagnose": self.diagnose, "plan": self.plan, "teach": self.teach,
                  "generate_variation": self.generate_variation, "report": self.report}[name](body, key, fp)
        if not self.asynchronous or name not in ASYNC_METHODS:
            return 200, result
        # 异步：同 key 同请求体返回同一个 job_id（契约 JobAccepted）
        job_id = str(uuid.uuid4()) if self.fault == "async_new_job_id" else self._id(key, fp, "job")
        self.jobs[job_id] = {"job_id": job_id, "method": name, "status": "succeeded", "usage_id": ctx.get("usage_id"),
                             "response": result}
        return 202, {"job_id": job_id, "method": name, "status": "queued", "poll_after_ms": 200,
                     "usage_id": ctx.get("usage_id"), "idempotency_key": key}


def serve(subject: str, credential: str, fault: str | None = None, asynchronous: bool = False) -> tuple[ThreadingHTTPServer, str]:
    """在后台线程启动，返回 (server, base_url)。"""
    adapter = ReferenceAdapter(subject, credential, fault, asynchronous)

    class Handler(BaseHTTPRequestHandler):
        def _go(self, verb):
            declared = self.headers.get("content-length") or "0"
            n = int(declared) if declared.isdigit() else -1
            if n < 0 or n > 1024 * 1024:
                status, body = 413, _problem(413, "INVALID_REQUEST", "request body too large or invalid length")
            else:
                status, body = adapter.handle(verb, self.path, self.headers, self.rfile.read(n) if n else b"")
            data = json.dumps(body, ensure_ascii=False).encode()
            self.send_response(status)
            error_type = "text/plain" if adapter.fault == "error_content_type" else "application/problem+json"
            self.send_header("content-type", error_type if status >= 400 else "application/json")
            self.send_header("content-length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):  # noqa: N802
            self._go("GET")

        def do_POST(self):  # noqa: N802
            self._go("POST")

        def log_message(self, *args):  # 不打印请求（可能含作答）
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{server.server_address[1]}"
