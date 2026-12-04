-- 人员与资质
-- 任务岗位无合资格在岗人员
-- 逐项查找没有人员同时满足班表、岗位时效、专项机位及缺勤条件的岗位。
-- 先补核班表和资质；具备基础条件的人选还要经过转场、占用和前序复核。
SELECT t.task_id AS 任务, t.stand AS 机位, s.role_id AS 岗位,
       COUNT(*) AS 需求名额, t.start_at AS 作业开始, t.end_at AS 作业结束
FROM task t
JOIN slot s ON s.task_id=t.task_id
WHERE t.airport=:airport AND t.status='ACTIVE' AND t.start_at<:end AND t.end_at>:start
  AND NOT EXISTS (
      SELECT 1 FROM person_guard p
      JOIN qualification q ON q.person_id=p.person_id AND q.role_id=s.role_id
      JOIN roster r ON r.person_id=p.person_id
      WHERE p.airport=t.airport
        AND q.valid_from<=t.start_at AND q.valid_until>=t.end_at
        AND r.start_at<=t.start_at AND r.end_at>=t.end_at
        AND NOT EXISTS (SELECT 1 FROM absence ab WHERE ab.person_id=p.person_id
                        AND ab.start_at<t.end_at AND ab.end_at>t.start_at)
        AND (NOT EXISTS (SELECT 1 FROM qualification_stand x WHERE x.person_id=p.person_id AND x.role_id=s.role_id)
             OR EXISTS (SELECT 1 FROM qualification_stand x WHERE x.person_id=p.person_id AND x.role_id=s.role_id AND x.stand=t.stand))
  )
GROUP BY t.task_id,t.stand,s.role_id,t.start_at,t.end_at
ORDER BY t.start_at,t.task_id,s.role_id
