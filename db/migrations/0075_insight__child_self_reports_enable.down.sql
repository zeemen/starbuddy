-- 撤销 0075：生效时间置空，家长重新读不到、导不出、删不了孩子的任何一条自述（回到 0074 的状态）。
-- 已经被家长删掉的回答不会恢复（逐条删除是物理删除，只留墓碑）。
UPDATE insight.guardian_visible_self_field SET visible_since = NULL;
