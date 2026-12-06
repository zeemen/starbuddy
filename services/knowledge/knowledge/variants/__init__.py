"""变式题草稿流水线（specs/variant-draft-pipeline）：离线三段式出题 + 验证器复解 + 教研审核。

- 第一段 explore：从源题挑公共字段（白名单 + 个人信息扫描，fail closed）；
- 第二、三段由 Generator 给出 JSON（计划、逐题），pipeline 做结构校验、不合格修复一次；
- resolve：SymPy 复解（复用 lint/mathcheck 的受限子进程验算），不信模型给的答案；
- 产物是草稿文件（variant-draft/1）与审核表：每道草稿 admission: draft、human_review_required: true，
  永远不直接进内容包或题目表，进入学生可见范围只能走现有准入流程。

流程设计参考 DeepTutor deeptutor/agents/question/pipeline.py（Apache-2.0）的三段式，只借流程，不引代码与 Prompt。
"""
