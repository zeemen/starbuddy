"""压测工具的输入错误（specs/log-no-db-error-text）：说明是本工具写的（参数、配置文件的形状），命令行原样写标准错误；
标准库与第三方的错误只写类名。是 ValueError 的子类，已有的 except ValueError / pytest.raises(ValueError) 照旧。"""
from __future__ import annotations


class ConfigInputError(ValueError):
    pass
