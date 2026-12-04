CREATE TABLE IF NOT EXISTS delivery_retry_receipt (
    airport VARCHAR(8) NOT NULL,
    request_id VARCHAR(96) CHARACTER SET ascii NOT NULL,
    payload_hash CHAR(64) CHARACTER SET ascii NOT NULL,
    event_id CHAR(36) CHARACTER SET ascii NOT NULL,
    old_state VARCHAR(16) NOT NULL,
    previous_attempts INT NOT NULL,
    reason VARCHAR(160) NOT NULL,
    recorded_at DATETIME(6) NOT NULL,
    PRIMARY KEY (airport, request_id),
    INDEX ix_retry_event (event_id, recorded_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
