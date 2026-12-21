"""编译命令行的输入错误（specs/log-no-db-error-text）：说明是本仓写的（对账报告、输出目录的形状与时效），命令行原样写标准错误；
标准库与第三方的错误只写类名。是 ValueError 的子类，已有的 except ValueError / pytest.raises(ValueError) 照旧。"""
from __future__ import annotations


class CompilerInputError(ValueError):
    pass
