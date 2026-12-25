-- 0093 题目登记加题型（specs/t3b-formal-mode-gaps 第一节）
-- 状态：草稿，由人执行，先在副本演练。请以单事务执行（psql -1）。
-- 用途：掌握计算的“稳定”门槛要求至少两种题型（防止只刷选择题），此前库里没有题型，正式模式到不了“稳定”。
-- 编码与学科插件契约 v1.1 的 PresentedItem.item_type 相同。题型由内容登记脚本（tools/content-register）从内容包写入；
-- 空值表示没有登记题型：该题照常判分、计入证据，只是不算进任何题型组（与此前行为一致）。
-- 写一次：学习服务只有 INSERT 权，不授 UPDATE（改题型会改写已算过的掌握）；要改就登记新的内容版本。不改已有数据与其他权限。

ALTER TABLE platform.item ADD COLUMN item_type text
  CONSTRAINT item_type_known CHECK (item_type IN ('single_choice', 'multi_choice', 'fill_blank', 'short_answer'));
COMMENT ON COLUMN platform.item.item_type IS
  '题型（编码同插件契约 v1.1 的 item_type）：内容登记时写入，之后不改；空表示未登记，掌握计算不把它算进题型组';
