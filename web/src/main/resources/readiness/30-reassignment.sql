-- 名额与交班
-- 分工变更去向
-- 按决定发生日期梳理人员替换或释放。
-- 核对原人员、新人员和决定原因。
SELECT h.decided_at AS 决定时刻,t.task_id AS 任务,s.role_id AS 岗位,s.slot_no AS 名额,
       h.old_person_id AS 原人员,h.person_id AS 新人员,h.operator_id AS 操作人,
       h.action AS 动作,h.reason AS 原因,h.decision_id AS 决定编号
FROM decision_history h JOIN slot s ON s.slot_id=h.slot_id JOIN task t ON t.task_id=s.task_id
WHERE t.airport=:airport AND h.decided_at>=:start AND h.decided_at<:end
  AND h.old_person_id IS NOT NULL AND NOT (h.old_person_id <=> h.person_id)
ORDER BY h.decided_at DESC,h.decision_id
