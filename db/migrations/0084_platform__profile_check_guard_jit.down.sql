-- 0084 回滚：去掉档案页阻断记录守卫的函数级 jit 设置，恢复 0037 的定义（只保留 search_path 设置）。
-- 状态：草稿，由人执行，先在副本演练。请以单事务执行（psql -1）。
-- 注意：回滚后学习服务每写一条阻断记录又要 JIT 编译（约 25–30 ms，新后端第一次还要加载 libLLVM）。

ALTER FUNCTION platform.profile_page_check_guard() RESET jit;
