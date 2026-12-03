-- Run once as a migration owner on a MySQL 8.4 database before starting the services.
CREATE TABLE IF NOT EXISTS acdm_leg_guard (
    flight_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS flight_current (
    flight_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    airport VARCHAR(8) NOT NULL,
    flight_no VARCHAR(16) NOT NULL,
    direction VARCHAR(3) NOT NULL,
    operation_date DATE NOT NULL,
    stand VARCHAR(32) NOT NULL,
    scheduled_at DATETIME(6) NOT NULL,
    estimated_at DATETIME(6),
    status VARCHAR(16) NOT NULL,
    revision BIGINT NOT NULL,
    source_version BIGINT NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    KEY ix_flight_run (airport, operation_date, scheduled_at, flight_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS flight_event (
    event_id CHAR(36) CHARACTER SET ascii PRIMARY KEY,
    flight_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    revision BIGINT NOT NULL,
    source_version BIGINT NOT NULL,
    message_id VARCHAR(96) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    airport VARCHAR(8) NOT NULL,
    flight_no VARCHAR(16) NOT NULL,
    direction VARCHAR(3) NOT NULL,
    operation_date DATE NOT NULL,
    stand VARCHAR(32) NOT NULL,
    scheduled_at DATETIME(6) NOT NULL,
    estimated_at DATETIME(6),
    status VARCHAR(16) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    UNIQUE KEY uq_flight_revision(flight_id,revision),
    UNIQUE KEY uq_flight_source(flight_id,source_version)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS acdm_receipt (
    message_id VARCHAR(96) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    flight_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    source_version BIGINT NOT NULL,
    content_hash CHAR(64) CHARACTER SET ascii NOT NULL,
    raw_xml MEDIUMBLOB NOT NULL,
    disposition VARCHAR(20) NOT NULL,
    review_airport VARCHAR(8),
    revision BIGINT,
    event_id CHAR(36) CHARACTER SET ascii,
    received_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    KEY ix_receipt_wait(flight_id,disposition,source_version)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS acdm_quarantine (
    quarantine_id BIGINT AUTO_INCREMENT PRIMARY KEY,
    received_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    reason VARCHAR(255) NOT NULL,
    review_airport VARCHAR(8),
    flight_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin,
    source_version BIGINT,
    content_hash CHAR(64) CHARACTER SET ascii NOT NULL,
    raw_xml MEDIUMBLOB NOT NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS flight_query_version (
    airport VARCHAR(8) NOT NULL,
    operation_date DATE NOT NULL,
    revision BIGINT NOT NULL,
    PRIMARY KEY(airport, operation_date)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS outbox (
    event_id CHAR(36) CHARACTER SET ascii PRIMARY KEY,
    flight_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    revision BIGINT NOT NULL,
    airport VARCHAR(8) NOT NULL,
    state VARCHAR(16) NOT NULL DEFAULT 'PENDING',
    attempts INT NOT NULL DEFAULT 0,
    available_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    lease_id CHAR(36) CHARACTER SET ascii,
    last_error VARCHAR(128),
    published_at DATETIME(6),
    UNIQUE KEY uq_outbox_version(flight_id,revision),
    KEY ix_outbox_ready(state,available_at)
) ENGINE=InnoDB;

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
