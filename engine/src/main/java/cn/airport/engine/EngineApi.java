package cn.airport.engine;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.ConcurrencyFailureException;
import org.springframework.http.ResponseEntity;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

@RestController
class EngineApi {
    private final Store s;
    private final CommandService commands;
    private final Eligibility eligibility;
    private final Ledger ledger;
    private final CandidateEvidence evidence;
    private final ShiftComparison comparison;
    private final ShiftHandover handovers;
    private final ShiftPreview shiftPreview;
    private final ReferenceMaintenance reference;
    private final byte[] credential;
    EngineApi(Store s,CommandService commands,Eligibility eligibility,Ledger ledger,ReferenceMaintenance reference,ShiftPreview shiftPreview,ShiftComparison comparison,ShiftHandover handovers,CandidateEvidence evidence,@Value("${engine.token}") String token) {
        if(token.isBlank()) throw new IllegalStateException("ENGINE_TOKEN is required");
        this.s=s;this.commands=commands;this.eligibility=eligibility;this.ledger=ledger;this.reference=reference;this.shiftPreview=shiftPreview;this.comparison=comparison;this.handovers=handovers;this.evidence=evidence;
        this.credential=("Bearer "+token).getBytes(StandardCharsets.UTF_8);
    }
    private void authenticate(String presented) {
        if(presented==null || !MessageDigest.isEqual(credential,presented.getBytes(StandardCharsets.UTF_8)))
            throw new DomainError(401,"服务身份未通过验证");
    }

    @GetMapping({"/health","/actuator/health"})
    Map<String,Object> health() {
        s.db.queryForObject("SELECT 1",Integer.class);
        return Map.of("status","UP","service","engine");
    }

    @PostMapping({"/internal/v1/assignments/confirm","/internal/v1/gaps/followup","/internal/v1/handover/offer",
                  "/internal/v1/handover/accept","/internal/v1/handover/batch","/internal/v1/availability","/internal/v1/ledger/close"})
    Map<String,Object> submit(@RequestHeader(value="Authorization",required=false) String auth,
            @RequestHeader("X-Operator") String operator,@RequestHeader("X-Airport") String airport,
            @RequestHeader("Idempotency-Key") String key,@RequestBody Map<String,Object> body,HttpServletRequest request) {
        authenticate(auth);
        String action=request.getServletPath().substring("/internal/v1/".length());
        return commands.run(action,airport,operator,key,body);
    }

    @GetMapping("/internal/v1/slots/{id}/candidates")
    @Transactional(readOnly=true,isolation=org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    Map<String,Object> candidates(@RequestHeader(value="Authorization",required=false) String auth,
            @RequestHeader("X-Operator") String operator,@RequestHeader("X-Airport") String airport,@PathVariable String id) {
        authenticate(auth);s.operator(airport,operator);
        var target=s.target(airport,id);
        return Map.of("items",eligibility.candidates(target),"taskVersion",target.get("task_version"),"slotVersion",target.get("slot_version"));
    }

    @GetMapping("/internal/v1/slots/{id}/evidence")
    Object evidence(@RequestHeader(value="Authorization",required=false) String auth,
            @RequestHeader("X-Operator") String operator,@RequestHeader("X-Airport") String airport,
            @PathVariable String id,@RequestParam String person,@RequestParam(required=false) String compare) {
        authenticate(auth);
        return evidence.read(airport,operator,id,person,compare);
    }

    @GetMapping("/internal/v1/shift-preview")
    ShiftPreview.Plan previewShift(@RequestHeader(value="Authorization",required=false) String auth,
            @RequestHeader("X-Operator") String operator,@RequestHeader("X-Airport") String airport,
            @RequestParam String shiftId) {
        authenticate(auth);
        return shiftPreview.preview(airport,operator,shiftId);
    }

    @GetMapping("/internal/v1/reference/receipts/{key}")
    Object referenceReceipt(@RequestHeader(value="Authorization",required=false) String auth,
            @RequestHeader("X-Operator") String operator,@RequestHeader("X-Airport") String airport,@PathVariable String key) {
        authenticate(auth);
        return reference.receipt(airport,operator,key);
    }

    @GetMapping("/internal/v1/reference/catalog")
    List<Map<String,Object>> referenceCatalog(@RequestHeader(value="Authorization",required=false) String auth,
            @RequestHeader("X-Operator") String operator,@RequestHeader("X-Airport") String airport) {
        authenticate(auth);
        return reference.catalog(airport,operator);
    }

    @PostMapping({"/internal/v1/reference/preview","/internal/v1/reference/commit"})
    Map<String,Object> referenceCommand(@RequestHeader(value="Authorization",required=false) String auth,
            @RequestHeader("X-Operator") String operator,@RequestHeader("X-Airport") String airport,
            @RequestHeader("Idempotency-Key") String key,@RequestBody Map<String,Object> body,HttpServletRequest request) {
        authenticate(auth);
        return reference.run(request.getServletPath().endsWith("/commit"),airport,operator,key,body);
    }

    @GetMapping("/internal/v1/handover/register")
    Object register(@RequestHeader(value="Authorization",required=false) String auth,
            @RequestHeader("X-Operator") String operator,@RequestHeader("X-Airport") String airport,@RequestParam String shiftId) {
        authenticate(auth);
        return handovers.register(airport,operator,shiftId);
    }
    @GetMapping("/internal/v1/ledger/compare")
    Object compare(@RequestHeader(value="Authorization",required=false) String auth,
            @RequestHeader("X-Operator") String operator,@RequestHeader("X-Airport") String airport,
            @RequestParam String shiftId,@RequestParam String from,@RequestParam(required=false) String to) {
        authenticate(auth);
        return comparison.read(airport,operator,shiftId,from,to);
    }

    @GetMapping("/internal/v1/ledger")
    @Transactional(readOnly=true,isolation=org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    Map<String,Object> ledger(@RequestHeader(value="Authorization",required=false) String auth,
            @RequestHeader("X-Operator") String operator,@RequestHeader("X-Airport") String airport,@RequestParam String shiftId,
            @RequestParam(required=false) String snapshotId) {
        authenticate(auth);s.operator(airport,operator);
        return ledger.read(airport,shiftId,snapshotId);
    }
    @ExceptionHandler(DomainError.class)
    ResponseEntity<Map<String,String>> domain(DomainError e) {
        return ResponseEntity.status(e.status).body(Map.of("error",e.getMessage(),"message",e.getMessage()));
    }
    @ExceptionHandler(ConcurrencyFailureException.class)
    ResponseEntity<Map<String,String>> concurrent(ConcurrencyFailureException e) {
        return ResponseEntity.status(409).body(Map.of("error","锁竞争，请使用原幂等键重试","message","锁竞争，请使用原幂等键重试"));
    }
}
