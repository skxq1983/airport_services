-- 名额与交班
-- 尚待接收的交班事项
-- 列出交接已提出、接班人尚未接收的名额。
-- 核对当前责任人，请指定接班人办理接收。
SELECT t.shift_id AS 班次,t.task_id AS 任务,s.role_id AS 岗位,s.slot_no AS 名额,
       g.owner AS 当前责任人,g.offered_by AS 移交人,g.offered_to AS 拟接班人,g.due_at AS 回查时刻
FROM gap_followup g JOIN slot s ON s.slot_id=g.slot_id JOIN task t ON t.task_id=s.task_id
WHERE t.airport=:airport AND t.status='ACTIVE' AND g.offered_to IS NOT NULL AND t.start_at<:end AND t.end_at>:start
ORDER BY g.due_at,t.task_id,s.slot_no
