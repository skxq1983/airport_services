-- 航班与任务
-- 有效任务机位待核
-- 查找机位缺失或主航段已改机位但任务仍记录旧值的情况。
-- 先核实修订处理情况，再复核人员。
SELECT t.task_id AS 任务,f.flight_no AS 航班,t.stand AS 作业机位,f.stand AS 主航段机位,
       t.flight_revision AS 任务修订,f.revision AS 主航段修订,t.start_at AS 开始
FROM task t JOIN flight_current f ON f.flight_id=t.flight_id AND f.airport=t.airport
WHERE t.airport=:airport AND t.status='ACTIVE' AND t.start_at<:end AND t.end_at>:start
  AND (t.stand IS NULL OR NOT (t.stand <=> f.stand))
ORDER BY t.start_at,t.task_id
