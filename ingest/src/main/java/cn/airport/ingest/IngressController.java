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
    private final SourceReceipts receipts;
    private final byte[] expected;
    private final FlightStore store;
    private final JdbcTemplate jdbc;

    public IngressController(@Value("${intake.token}") String token, FlightStore store, JdbcTemplate jdbc, SourceReceipts receipts) {
        if (token.isBlank()) throw new IllegalArgumentException("INTAKE_TOKEN is required");
        this.expected = ("Bearer " + token).getBytes(StandardCharsets.UTF_8);
        this.store = store;
        this.jdbc = jdbc;
        this.receipts=receipts;
    }

    @PostMapping(value="/api/v1/acdm", consumes={"application/xml","text/xml"})
    public ResponseEntity<?> receive(HttpServletRequest request) throws IOException {
        if (!authorized(request)) {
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

    @PostMapping(value="/api/v1/acdm/receipts",consumes="application/json")
    public ResponseEntity<?> receipts(HttpServletRequest request,@RequestBody SourceReceipts.Manifest keys) {
        if (!authorized(request)) return ResponseEntity.status(401).body(Map.of("error","AUTH_REQUIRED"));
        return ResponseEntity.ok(receipts.find(keys));
    }

    private boolean authorized(HttpServletRequest request) {
        String header=request.getHeader("Authorization");
        return header!=null && MessageDigest.isEqual(expected,header.getBytes(StandardCharsets.UTF_8));
    }

    @PostMapping(value="/api/v1/acdm/batch",consumes="application/zip")
    public ResponseEntity<?> receiveBatch(@RequestParam(defaultValue="preview") String mode,
                                          HttpServletRequest request) throws IOException {
        if (!authorized(request)) return ResponseEntity.status(401).body(Map.of("error","AUTH_REQUIRED"));
        if (!mode.equals("preview") && !mode.equals("submit")) {
            return ResponseEntity.badRequest().body(Map.of("error","MODE_REQUIRED"));
        }
        byte[] raw=request.getInputStream().readNBytes(FlightBatch.MAX_COMPRESSED+1);
        if (raw.length>FlightBatch.MAX_COMPRESSED) {
            return ResponseEntity.status(413).body(Map.of("error","BATCH_TOO_LARGE"));
        }
        try {
            var result=FlightBatch.process(raw,mode.equals("submit"),store);
            if (result.totals().containsKey("INVALID")) return ResponseEntity.unprocessableEntity().body(result);
            boolean incomplete=result.totals().containsKey("CONFLICT") || result.totals().containsKey("RECEIPT_UNKNOWN");
            return ResponseEntity.status(incomplete?207:200).body(result);
        } catch (IllegalArgumentException ex) {
            return ResponseEntity.badRequest().body(Map.of("error","INVALID_ARCHIVE","reason",ex.getMessage()));
        }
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
