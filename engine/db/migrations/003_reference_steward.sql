CREATE TABLE IF NOT EXISTS reference_steward (
    airport VARCHAR(8) NOT NULL,
    operator_id VARCHAR(64) NOT NULL,
    valid_from DATETIME NOT NULL,
    valid_until DATETIME NOT NULL,
    PRIMARY KEY (airport, operator_id),
    FOREIGN KEY (airport, operator_id) REFERENCES engine_operator (airport, operator_id),
    CHECK (valid_from < valid_until)
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_bin;
