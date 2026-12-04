-- 航班与任务
-- 未追平的航班修订
-- 对照入库修订号和引擎已应用修订号，按差距排序。
-- 持续有差距时交运维核对消息和待重试记录。
SELECT f.flight_id AS 航段,f.flight_no AS 航班,f.updated_at AS 最近接入,f.revision AS 接入修订,
       COALESCE(c.applied_revision,0) AS 已应用,f.revision-COALESCE(c.applied_revision,0) AS 相差修订数
FROM flight_current f LEFT JOIN engine_cursor c ON c.flight_id=f.flight_id
WHERE f.airport=:airport AND f.operation_date>=DATE(:start) AND f.operation_date<DATE(:end)
  AND f.revision<>COALESCE(c.applied_revision,0)
ORDER BY 相差修订数 DESC,f.updated_at,f.flight_id
