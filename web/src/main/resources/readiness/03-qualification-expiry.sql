-- 人员与资质
-- 资格到期交接
-- 列出到期日在所选区间的资格，并显示到期时刻有无已登记续期。
-- 对仍需排班的人员复核证照及续期记录。
SELECT p.person_id AS 工号, p.person_name AS 姓名, q.role_id AS 岗位,
       q.valid_from AS 生效, q.valid_until AS 到期,
       CASE WHEN EXISTS (
           SELECT 1 FROM qualification nxt
           WHERE nxt.person_id = q.person_id AND nxt.role_id = q.role_id
             AND nxt.valid_from <= q.valid_until AND nxt.valid_until > q.valid_until
       ) THEN '已接续' ELSE '待核实续期' END AS 接续情况
FROM qualification q
JOIN person_guard p ON p.person_id = q.person_id
WHERE p.airport = :airport AND q.valid_until >= :start AND q.valid_until < :end
ORDER BY q.valid_until, p.person_id, q.role_id
