-- 人员与资质
-- 有班表但无有效资格
-- 检查所选期间有班表、却没有任何岗位资格与该段班表相交的人员。
-- 核实资格生效与到期时间，再进入任务分工查看具体岗位的可用人选。
SELECT p.person_id AS 工号, p.person_name AS 姓名, r.start_at AS 开始, r.end_at AS 结束,
       r.start_stand AS 起班机位
FROM person_guard p
JOIN roster r ON r.person_id = p.person_id
WHERE p.airport = :airport AND r.start_at < :end AND r.end_at > :start
  AND NOT EXISTS (
      SELECT 1 FROM qualification q
      WHERE q.person_id = p.person_id
        AND q.valid_from < LEAST(r.end_at, :end)
        AND q.valid_until > GREATEST(r.start_at, :start)
  )
ORDER BY r.start_at, p.person_id
