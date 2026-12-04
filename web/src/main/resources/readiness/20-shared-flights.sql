-- 航班与任务
-- 共用作业的有效航段
-- 找出有多条有效航段关联的任务及当前主航段。
-- 航段撤销时，核对其余关联和保留的分工。
SELECT t.task_id AS 共用任务,t.flight_id AS 当前主航段,t.template_id AS 模板,COUNT(*) AS 有效关联数,
       GROUP_CONCAT(l.flight_id ORDER BY l.flight_id SEPARATOR ' / ') AS 航段,t.start_at AS 作业开始
FROM task t JOIN task_flight l ON l.task_id=t.task_id AND l.active=TRUE
WHERE t.airport=:airport AND t.start_at<:end AND t.end_at>:start
GROUP BY t.task_id,t.flight_id,t.template_id,t.start_at
HAVING COUNT(*)>1
ORDER BY t.start_at,t.task_id
