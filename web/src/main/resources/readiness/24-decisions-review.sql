-- 名额与交班
-- 待复核的已有分工
-- 列出已有人员但仍挂有复核原因的名额。
-- 从任务分工对当前条件复核，再确认原人或换派。
SELECT t.task_id AS 任务,t.shift_id AS 班次,s.role_id AS 岗位,s.slot_no AS 名额,
       p.person_name AS 当前人员,a.review_reason AS 复核原因,t.start_at AS 作业开始,a.confirmed_at AS 确认时间
FROM task t JOIN slot s ON s.task_id=t.task_id JOIN assignment a ON a.slot_id=s.slot_id
JOIN person_guard p ON p.person_id=a.person_id AND p.airport=t.airport
WHERE t.airport=:airport AND t.status='ACTIVE' AND a.review_reason IS NOT NULL AND t.start_at<:end AND t.end_at>:start
ORDER BY t.start_at,t.task_id,s.role_id,s.slot_no
