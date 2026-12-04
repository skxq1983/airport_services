-- 人员与资质
-- 同人班表重叠
-- 列出同一人员相交的两段班表。首尾时刻正好衔接视为正常。
-- 向排班岗位核实真实的起班机位与覆盖时段。
SELECT p.person_id AS 工号, p.person_name AS 姓名,
       a.start_at AS 第一段开始, a.end_at AS 第一段结束, a.start_stand AS 第一段起点,
       b.start_at AS 第二段开始, b.end_at AS 第二段结束, b.start_stand AS 第二段起点
FROM person_guard p
JOIN roster a ON a.person_id = p.person_id
JOIN roster b ON b.person_id = a.person_id
             AND b.start_at > a.start_at AND b.start_at < a.end_at
WHERE p.airport = :airport
  AND a.end_at > :start AND b.end_at > :start AND b.start_at < :end
ORDER BY p.person_id, a.start_at, b.start_at
