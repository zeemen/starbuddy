-- 0067 回滚：摘掉个人层表上的删除封口守卫，删除守卫函数。
-- 状态：草稿，由人执行，先在副本演练。请以单事务执行（psql -1）。
-- 注意：回滚后删除完成的档案又能被家长侧入口与周报写入，与删除交错的写入也会复活（回到 specs/sie-deletion-generation lessons 缺口 1–3）。
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT t.tgrelid::regclass AS rel FROM pg_trigger t
            WHERE t.tgname = 'erasure_fence' AND t.tgparentid = 0 AND t.tgfoid = 'platform.erasure_fence()'::regprocedure LOOP
    EXECUTE format('DROP TRIGGER erasure_fence ON %s', r.rel);
  END LOOP;
END $$;
DROP FUNCTION platform.erasure_fence();
