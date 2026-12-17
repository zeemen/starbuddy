-- 0084 档案页阻断记录守卫关 JIT（specs/kge-profile-check-jit）。只读系统目录，不写数据。
-- 守卫“确实不用 JIT”的行为由 services/learning/tests/test_mastery_profile_db.py 的
-- test_block_record_guard_never_uses_jit 用 auto_explain 在强制 JIT 的会话里核对；这里只核对函数级设置本身。
SELECT t.ok((SELECT 'jit=off' = ANY (proconfig) FROM pg_proc WHERE oid = 'platform.profile_page_check_guard()'::regprocedure),
            '阻断记录守卫：函数级 jit = off（0084）');
SELECT t.ok((SELECT 'search_path=pg_catalog, platform, pg_temp' = ANY (proconfig)
               FROM pg_proc WHERE oid = 'platform.profile_page_check_guard()'::regprocedure),
            '阻断记录守卫：0037 的 search_path 设置保留');
SELECT t.ok((SELECT tgfoid = 'platform.profile_page_check_guard()'::regprocedure AND tgenabled = 'O'
               FROM pg_trigger WHERE tgrelid = 'platform.profile_page_check'::regclass AND tgname = 'profile_page_check_guard'),
            '阻断记录守卫：触发器仍挂在这个函数上');
