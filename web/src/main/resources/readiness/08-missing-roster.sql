-- 人员与资质
-- 分工超出整段班表
-- 查找从作业开始到结束没有单一在岗班次完整覆盖的已派人员。
-- 核实班表或调整分工。跨日任务按实际起止时间核对。
SELECT t.task_id AS 任务, t.stand AS 机位, s.role_id AS 岗位,
       p.person_name AS 姓名, t.start_at AS 作业开始, t.end_at AS 作业结束
FROM task t
JOIN slot s ON s.task_id = t.task_id
JOIN assignment a ON a.slot_id = s.slot_id
JOIN person_guard p ON p.person_id = a.person_id AND p.airport = t.airport
WHERE t.airport = :airport AND t.status='ACTIVE'
  AND t.start_at < :end AND t.end_at > :start
  AND NOT EXISTS (
      SELECT 1 FROM roster r
      WHERE r.person_id=a.person_id AND r.start_at<=t.start_at AND r.end_at>=t.end_at
  )
ORDER BY t.start_at,t.task_id,s.slot_no
