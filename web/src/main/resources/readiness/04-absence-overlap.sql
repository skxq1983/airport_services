-- 人员与资质
-- 缺勤与值班交集
-- 按人计算缺勤登记实际占用选定值班时段的分钟数。
-- 核实时间边界，必要时在任务分工中办理缺勤或返岗。
SELECT p.person_id AS 工号, p.person_name AS 姓名, r.start_stand AS 起班机位,
       GREATEST(a.start_at, r.start_at, :start) AS 交集开始,
       LEAST(a.end_at, r.end_at, :end) AS 交集结束,
       TIMESTAMPDIFF(MINUTE, GREATEST(a.start_at,r.start_at,:start),
                     LEAST(a.end_at,r.end_at,:end)) AS 影响分钟,
       a.reason AS 缺勤说明
FROM absence a
JOIN person_guard p ON p.person_id = a.person_id
JOIN roster r ON r.person_id = a.person_id
WHERE p.airport = :airport
  AND LEAST(a.end_at,r.end_at,:end) > GREATEST(a.start_at,r.start_at,:start)
ORDER BY 交集开始, p.person_id
