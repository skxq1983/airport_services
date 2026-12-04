-- Absolute UTC intervals, scoped to one directed leg. A null duration closes the leg.
CREATE TABLE IF NOT EXISTS transfer_window (
    airport VARCHAR(8) NOT NULL,
    from_stand VARCHAR(32) NOT NULL,
    to_stand VARCHAR(32) NOT NULL,
    starts_at DATETIME NOT NULL,
    ends_at DATETIME NOT NULL,
    minutes_needed INT NULL,
    notice VARCHAR(160) NOT NULL,
    PRIMARY KEY (airport, from_stand, to_stand, starts_at),
    INDEX ix_transfer_window_end (airport, ends_at),
    FOREIGN KEY (airport, from_stand, to_stand)
        REFERENCES transfer_time (airport, from_stand, to_stand),
    CHECK (ends_at > starts_at),
    CHECK (minutes_needed IS NULL OR minutes_needed BETWEEN 0 AND 1440)
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_bin;
