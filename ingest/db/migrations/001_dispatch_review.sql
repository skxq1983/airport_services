-- For an existing installation built without acdm_review. A new database uses ingest.sql only.
ALTER TABLE acdm_receipt ADD COLUMN review_airport VARCHAR(8);
ALTER TABLE acdm_quarantine ADD COLUMN review_airport VARCHAR(8),
    ADD COLUMN flight_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin,
    ADD COLUMN source_version BIGINT;
CREATE OR REPLACE SQL SECURITY DEFINER VIEW acdm_review AS
SELECT CONCAT('R-',SHA2(r.message_id,256)) AS issue_id, r.review_airport AS airport,
       r.flight_id,r.source_version,r.disposition,r.received_at,
       CASE r.disposition WHEN 'WAITING' THEN '缺少该增量所依赖的前一版航班动态'
                          ELSE '同一源版本出现不同内容，需核实权威动态' END AS reason
FROM acdm_receipt r INNER JOIN flight_current f
  ON f.flight_id=r.flight_id AND f.airport=r.review_airport
WHERE r.review_airport IS NOT NULL AND r.disposition IN ('WAITING','CONFLICT')
UNION ALL
SELECT CONCAT('Q-',q.quarantine_id),q.review_airport,q.flight_id,q.source_version,
       'CONFLICT',q.received_at,'同一消息编号收到不同内容，需核对发送记录'
FROM acdm_quarantine q INNER JOIN flight_current f
  ON f.flight_id=q.flight_id AND f.airport=q.review_airport
WHERE q.review_airport IS NOT NULL AND q.reason='MESSAGE_ID_COLLISION';
