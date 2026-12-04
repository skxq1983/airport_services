-- 人员与资质
-- 岗位专项机位授权
-- 列出所选期间内有效资格对应的专项授权机位。
-- 核实专项授权清单是否覆盖拟派机位。
SELECT p.person_name AS 姓名, p.person_id AS 工号, q.role_id AS 岗位,
       s.stand AS 授权机位, q.valid_from AS 资格起始, q.valid_until AS 资格终止
FROM qualification_stand s
JOIN person_guard p ON p.person_id = s.person_id
JOIN qualification q ON q.person_id = s.person_id AND q.role_id = s.role_id
WHERE p.airport = :airport AND q.valid_from < :end AND q.valid_until > :start
ORDER BY q.role_id,s.stand,p.person_id,q.valid_from
