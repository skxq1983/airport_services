-- 名额与交班
-- 回查已到期的缺额
-- 列出回查时刻已经到达且仍待落实的名额。
-- 联系跟进人；需继续跟进时更新期限。
SELECT g.owner AS 跟进人,t.task_id AS 任务,s.role_id AS 岗位,s.slot_no AS 名额,
       g.due_at AS 回查时刻,TIMESTAMPDIFF(MINUTE,g.due_at,:now) AS 超期分钟,g.reason AS 说明
FROM gap_followup g JOIN slot s ON s.slot_id=g.slot_id JOIN task t ON t.task_id=s.task_id
LEFT JOIN assignment a ON a.slot_id=s.slot_id
WHERE t.airport=:airport AND t.status='ACTIVE' AND g.due_at<=:now
  AND (a.slot_id IS NULL OR a.review_reason IS NOT NULL) AND t.start_at<:end AND t.end_at>:start
ORDER BY g.due_at,t.task_id,s.role_id,s.slot_no
