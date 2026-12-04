-- 任务规则
-- 同模板多个版本同时适用
-- 找出有效区间相交的同向同模板版本。较高版本可能在较低版本仍有效时接管新任务。
-- 确认两个版本的生效和发布时间；既有任务仍使用初始版本。
WITH versions AS (
    SELECT DISTINCT airport,direction,template_id,version_no,valid_from,valid_until,published_at
    FROM task_rule WHERE airport=:airport AND valid_from<:end AND valid_until>:start
)
SELECT a.direction AS 方向, a.template_id AS 模板, a.version_no AS 较早版本,
       b.version_no AS 较新版本, GREATEST(a.valid_from,b.valid_from,:start) AS 重叠开始,
       LEAST(a.valid_until,b.valid_until,:end) AS 重叠结束,
       b.published_at AS 新版发布
FROM versions a
JOIN versions b ON b.direction=a.direction AND b.template_id=a.template_id AND b.version_no>a.version_no
WHERE a.valid_from<b.valid_until AND b.valid_from<a.valid_until
ORDER BY a.template_id,a.direction,a.version_no,b.version_no
