-- 人员与资质
-- 有效分工遇到缺勤
-- 核对已有分工与缺勤时段是否相交，按名额列出需优先复核的人员。
-- 从任务分工打开对应名额，先核实缺勤登记，再决定是否换派。
SELECT t.task_id AS 任务, s.role_id AS 岗位, s.slot_no AS 名额,
       p.person_name AS 姓名, t.start_at AS 作业开始, t.end_at AS 作业结束,
       ab.start_at AS 缺勤开始, ab.end_at AS 缺勤结束, ab.reason AS 说明
FROM task t
JOIN slot s ON s.task_id = t.task_id
JOIN assignment a ON a.slot_id = s.slot_id
JOIN person_guard p ON p.person_id = a.person_id AND p.airport=t.airport
JOIN absence ab ON ab.person_id = a.person_id
WHERE t.airport = :airport AND t.status = 'ACTIVE'
  AND GREATEST(t.start_at, ab.start_at, :start) < LEAST(t.end_at, ab.end_at, :end)
ORDER BY t.start_at, t.task_id, s.role_id, s.slot_no
