package cn.airport.ingest;

import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataAccessException;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.*;

@RestController
public class IngressController {
    private final byte[] expected;
    private final FlightStore store;
    private final JdbcTemplate jdbc;

    public IngressController(@Value("${intake.token}") String token, FlightStore store, JdbcTemplate jdbc) {
        if (token.isBlank()) throw new IllegalArgumentException("INTAKE_TOKEN is required");
        this.expected = ("Bearer " + token).getBytes(StandardCharsets.UTF_8);
        this.store = store;
        this.jdbc = jdbc;
    }

    @PostMapping(value="/api/v1/acdm", consumes={"application/xml","text/xml"})
    public ResponseEntity<?> receive(HttpServletRequest request) throws IOException {
        String header = request.getHeader("Authorization");
        if (header == null || !MessageDigest.isEqual(expected,header.getBytes(StandardCharsets.UTF_8))) {
            return ResponseEntity.status(401).body(Map.of("error","AUTH_REQUIRED"));
        }
        byte[] raw = request.getInputStream().readNBytes(FlightMessage.MAX_BYTES+1);
        if (raw.length>FlightMessage.MAX_BYTES) return ResponseEntity.status(413).body(Map.of("error","MESSAGE_TOO_LARGE"));
        FlightMessage message;
        try {
            message = FlightMessage.parse(raw);
        } catch (IllegalArgumentException ex) {
            store.quarantine(raw, ex.getMessage());
            return ResponseEntity.unprocessableEntity().body(Map.of("error","INVALID_XML","reason",ex.getMessage()));
        }
        FlightStore.Receipt receipt = store.receive(message,raw);
        int status = switch(receipt.disposition()) {
            case "CONFLICT" -> 409;
            case "WAITING" -> 202;
            case "APPLIED" -> receipt.duplicate()?200:201;
            default -> 200;
        };
        return ResponseEntity.status(status).body(receipt);
    }

    @GetMapping("/health")
    public Map<String,Object> health() {
        return Map.of("service","ingest","status","UP","pending",
                jdbc.queryForObject("SELECT COUNT(*) FROM outbox WHERE state <> 'PUBLISHED'",Long.class));
    }

    @ExceptionHandler(DataAccessException.class)
    ResponseEntity<?> unavailable(DataAccessException error) {
        return ResponseEntity.status(503).body(Map.of("error","STORAGE_UNAVAILABLE","retryable",true));
    }
}
