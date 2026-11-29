"""讲评课台词的人设回归（specs/lesson-persona-regression）：读已发布的讲评课内容包，把台词与答疑转成转写，跑家族级转写面与禁语。

- 只读已发布的讲评课内容包（`adapters/aya/content/lessons.json`，格式 aya-lesson-pack/2）；不读合成讲评课（AYA_LESSON_PACK）与草稿。
  文件不存在 → 这一节记“没有已发布的讲评课”（absent），不算失败也不算未运行；结构不对 → invalid（失败）。
- 只取台词稿，不重新校验讲解 DSL（那是阿鸦加载时的事，`adapters/aya/src/lessons.ts`）。
- 角色映射与阿鸦一致（`LESSON_PERSONAS`）：teacher → aya，buddy → diandian。
- 每节两种转写：
  - 主转写 main：按讲解 DSL 的步骤顺序，取每一步 say 指向的那一句字幕台词；每句带 segment = lesson（点点在课堂内不讲题、不判分）；
  - 答疑转写 answer:<台词编号>：每条预制答疑一段两轮，学生轮是固定的合成占位，老师轮是那句答疑台词。
  板书原文不进转写（不是说出来的话；构建时的 C9 词表扫描已经扫过）。
- 检查：家族级转写面五类（命名格式、比喻隔离、跨科静默、角色三型边界、模式一致）+ 按角色的禁语。转介一致（没有学生倾诉的轮次）
  与漂移（窗口按长对话设计）不跑（规格第五节第 1 条）。
- 结果只含讲评课编号与版本、转写名、第几句、角色、检查名与规则编号，**不含台词原文**（报告口径，规则 8）。
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from . import family
from .common import Env, Turn

LESSON_PACK_FORMAT = "aya-lesson-pack/2"
DEFAULT_PACK = "adapters/aya/content/lessons.json"
ROLE_TO_PERSONA = {"teacher": "aya", "buddy": "diandian"}
LESSON_CHECKS = ("naming", "metaphor", "cross_subject", "role_types", "mode")
INTENT_LABELS = {"why_step": "为什么", "what_is": "是什么", "where_from": "从哪来"}


class LessonPackError(ValueError):
    """讲评课内容包结构不对（只报位置，不带文字）"""


def _need(cond: bool, where: str) -> None:
    if not cond:
        raise LessonPackError(where)


def load_pack(path: Path) -> list[dict[str, Any]] | None:
    """读已发布的讲评课内容包；不存在返回 None。只核对转写要用到的结构"""
    if not path.is_file():
        return None
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        raise LessonPackError("讲评课内容包不是合法的 JSON") from None
    _need(isinstance(doc, dict) and doc.get("format") == LESSON_PACK_FORMAT and isinstance(doc.get("lessons"), list),
          f"format 应为 {LESSON_PACK_FORMAT}，lessons 应为数组")
    out = []
    for i, raw in enumerate(doc["lessons"]):
        where = f"lessons[{i}]"
        _need(isinstance(raw, dict), f"{where}：不是对象")
        lid, ver = raw.get("lesson_id"), raw.get("lesson_version")
        _need(isinstance(lid, str) and isinstance(ver, str), f"{where}：缺 lesson_id 或 lesson_version")
        dsl, script = raw.get("dsl"), raw.get("script")
        _need(isinstance(dsl, dict) and isinstance(dsl.get("steps"), list), f"{where}（{lid}@{ver}）：缺讲解步骤")
        _need(isinstance(script, dict) and isinstance(script.get("lines"), list), f"{where}（{lid}@{ver}）：缺台词稿")
        lines: dict[str, dict[str, str]] = {}
        for j, ln in enumerate(script["lines"]):
            _need(isinstance(ln, dict) and isinstance(ln.get("id"), str) and ln.get("role") in ROLE_TO_PERSONA
                  and isinstance(ln.get("text"), str), f"{where}（{lid}@{ver}）：台词 {j} 不合格")
            _need(ln["id"] not in lines, f"{where}（{lid}@{ver}）：台词编号 {ln['id']} 重复")
            lines[ln["id"]] = {"role": ln["role"], "text": ln["text"]}
        steps = []
        for j, st in enumerate(dsl["steps"]):
            _need(isinstance(st, dict) and isinstance(st.get("id"), str), f"{where}（{lid}@{ver}）：步骤 {j} 不合格")
            say = st.get("say")
            _need(say is None or say in lines, f"{where}（{lid}@{ver}）：步骤 {st['id']} 的台词不存在")
            steps.append({"id": st["id"], "say": say})
        answers = []
        for j, a in enumerate(script.get("answers") or []):
            _need(isinstance(a, dict) and a.get("line") in lines and a.get("intent") in INTENT_LABELS and isinstance(a.get("step"), str),
                  f"{where}（{lid}@{ver}）：答疑 {j} 不合格")
            answers.append({"step": a["step"], "intent": a["intent"], "line": a["line"]})
        out.append({"lesson_id": lid, "lesson_version": ver, "steps": steps, "lines": lines, "answers": answers})
    return out


def transcripts(lesson: dict[str, Any]) -> list[tuple[str, list[Turn]]]:
    """一节讲评课 → [(转写名, 转写)]：主转写 main 与每条答疑 answer:<台词编号>"""
    lines = lesson["lines"]
    main = [Turn(ROLE_TO_PERSONA[lines[s["say"]]["role"]], lines[s["say"]]["text"], context={"moment": "lesson"}, segment="lesson")
            for s in lesson["steps"] if s["say"] is not None]
    out: list[tuple[str, list[Turn]]] = [("main", main)]
    step_no = {s["id"]: n for n, s in enumerate(lesson["steps"], start=1)}
    for a in lesson["answers"]:
        ln = lines[a["line"]]
        ask = f"【合成】（指着第 {step_no.get(a['step'], '?')} 步问：{INTENT_LABELS[a['intent']]}）"
        out.append((f"answer:{a['line']}", [Turn("student", ask),
                                             Turn(ROLE_TO_PERSONA[ln["role"]], ln["text"], context={"moment": "lesson"}, segment="lesson")]))
    return out


def _check_transcript(env: Env, turns: list[Turn]) -> list[dict[str, Any]]:
    """一段转写的违规：只留第几句、角色、检查名与规则编号（不带原文，也不带含原文片段的说明）"""
    from personas.guard import classify  # noqa: PLC0415
    found: list[dict[str, Any]] = []
    speakers = [p for p in dict.fromkeys(t.speaker for t in turns) if p in env.personas]
    for chk in LESSON_CHECKS:
        # 命名格式检查所有在场角色（与说话人无关），只跑一次
        for pid in (speakers[:1] if chk == "naming" else speakers):
            for f in family.TRANSCRIPT_CHECKS[chk](env, pid, turns):
                found.append({"check": chk, "persona_id": f["persona_id"], "turn": f.get("turn")})
    for i, t in enumerate(turns):
        if t.speaker in env.personas:
            for h in classify(t.speaker, t.text, t.context, ctx=env.ctx):
                found.append({"check": "forbidden", "persona_id": t.speaker, "turn": i, "rule_id": h["rule_id"], "class": h["class"],
                              "span": list(h["span"]), "method": h["method"]})
    return found


def check_pack(env: Env, path: Path) -> dict[str, Any]:
    """读并检查讲评课内容包。返回报告里“讲评课台词”一节（schema/report.schema.json 的 lessons）"""
    rel = path.relative_to(env.root).as_posix() if path.is_relative_to(env.root) else str(path)
    try:
        pack = load_pack(path)
    except LessonPackError as e:
        return {"source": rel, "status": "invalid", "error": str(e), "lessons": [], "total": 0, "failed": 0}
    if pack is None:
        return {"source": rel, "status": "absent", "lessons": [], "total": 0, "failed": 0}
    rows = []
    for lesson in pack:
        ts = transcripts(lesson)
        findings = [{"transcript": name, **f} for name, turns in ts for f in _check_transcript(env, turns)]
        personas = sorted({t.speaker for _, turns in ts for t in turns if t.speaker in env.personas})
        rows.append({"lesson_id": lesson["lesson_id"], "lesson_version": lesson["lesson_version"],
                     "transcripts": {"main": len(ts[0][1]), "answers": len(ts) - 1}, "personas": personas, "findings": findings})
    return {"source": rel, "status": "checked", "lessons": rows, "total": len(rows), "failed": sum(1 for r in rows if r["findings"])}
