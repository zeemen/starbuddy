"""变式题草稿流水线的命令行：只做源题文件检查，不调用模型。

  .venv/bin/python -m knowledge.variants check-source <源题文件>

生成草稿要经模型路由，与全量重编一样只提供 Python 接口（由部署方传入路由）：
  batch = await pipeline.run(source_doc, item_ref, prompt.RouterGenerator(router), count)
  pipeline.draft_file(batch); pipeline.review_table(batch)

退出码：0 源题文件合格；2 不合格（只输出位置与规则，不回显内容）。
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

from .explore import VariantError, load_source


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m knowledge.variants", description="变式题草稿流水线（specs/variant-draft-pipeline）")
    sub = ap.add_subparsers(dest="cmd", required=True)
    chk = sub.add_parser("check-source", help="检查源题文件（variant-source/1）：结构、陷阱码、个人信息")
    chk.add_argument("source", type=Path)
    args = ap.parse_args(argv)
    try:
        doc = load_source(args.source)
    except VariantError as e:
        print(f"variants: {e}")
        return 2
    unverified = sum(1 for it in doc["items"] if it["license_status"] not in ("licensed", "original", "public"))
    print(f"variants: 源题文件合格（{len(doc['items'])} 道，其中来源待核或受限 {unverified} 道；synthetic: {str(doc['synthetic']).lower()}）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
