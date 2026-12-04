package cn.airport.ingest;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api/v1/acdm/operations")
class DeliveryOperations {
    record Delivery(String event,String flight,long revision,String state,int attempts,
                    LocalDateTime nextAttempt,String lastFailure,LocalDateTime published) {}
    record Summary(String state,long count,LocalDateTime earliest) {}
    record Retry(String state,int attempts,String reason) {}
    record Receipt(String request,String event,String oldState,int attempts,LocalDateTime accepted) {}
    private final JdbcTemplate db;
    private final String airport;
    private final byte[] secret;
    private static final Set<String> STATES=Set.of("PENDING","LEASED","PUBLISHED","HELD");

    DeliveryOperations(JdbcTemplate db,@Value("${intake.ops-airport:}") String airport,
                       @Value("${intake.ops-token:}") String token) {
        this.db=db;this.airport=airport;
        if(!token.isBlank() && (!airport.matches("[A-Z0-9]{2,8}") || token.length()<24))
            throw new IllegalArgumentException("Dedicated delivery maintenance credentials and station are required");
        this.secret=token.isBlank()?null:("Bearer "+token).getBytes(StandardCharsets.UTF_8);
    }

    private void authorize(String token) {
        if(secret==null)throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        if(token==null || !MessageDigest.isEqual(secret,token.getBytes(StandardCharsets.UTF_8)))
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED,"接入维护身份无效");
    }
    private static ResponseStatusException invalid(String message){
        return new ResponseStatusException(HttpStatus.BAD_REQUEST,message);
    }
    private static String eventId(String value){
        try {
            if(!UUID.fromString(value).toString().equalsIgnoreCase(value))throw invalid("事件编号格式无效");
        }catch(IllegalArgumentException e){throw invalid("事件编号格式无效");}
        return value;
    }
    @GetMapping("/summary")
    public List<Summary> summary(@RequestHeader(value="Authorization",required=false) String credential){
        authorize(credential);
        return db.query("""
            SELECT state,COUNT(*),MIN(available_at) FROM outbox WHERE airport=?
            GROUP BY state ORDER BY state
            """,(rs,i)->new Summary(rs.getString(1),rs.getLong(2),rs.getObject(3,LocalDateTime.class)),airport);
    }

    @GetMapping("/events")
    public List<Delivery> events(@RequestHeader(value="Authorization",required=false) String credential,
                                 @RequestParam(defaultValue="HELD") String state,@RequestParam(defaultValue="") String flightId){
        authorize(credential);
        if(!STATES.contains(state)||flightId.length()>64)throw invalid("对象或状态无效");
        return db.query("""
            SELECT event_id,flight_id,revision,state,attempts,available_at,last_error,published_at
            FROM outbox WHERE airport=? AND state=? AND (?='' OR flight_id=?)
            ORDER BY available_at,event_id LIMIT 100
            """,(rs,i)->new Delivery(rs.getString(1),rs.getString(2),rs.getLong(3),rs.getString(4),rs.getInt(5),
                rs.getObject(6,LocalDateTime.class),rs.getString(7),rs.getObject(8,LocalDateTime.class)),
                airport,state,flightId,flightId);
    }

    @PostMapping("/events/{event}/retry")
    @Transactional(isolation=Isolation.READ_COMMITTED)
    public Receipt retry(@RequestHeader(value="Authorization",required=false) String credential,
                         @RequestHeader("Idempotency-Key") String key,@PathVariable String event,@RequestBody Retry input) {
        authorize(credential);
        eventId(event);
        if(key==null||!key.matches("[A-Za-z0-9_.:-]{1,96}")||input==null||input.reason()==null
            ||input.reason().isBlank()||input.reason().length()>160||input.attempts()<0||input.state()==null
            ||!Set.of("PENDING","HELD").contains(input.state()))throw invalid("需要待发或暂挂状态、尝试次数和办理说明");
        String hash=FlightStore.digest((event+"\n"+input.state()+"\n"+input.attempts()+"\n"+input.reason()).getBytes(StandardCharsets.UTF_8));
        // Serialize on the event before reading a receipt. A publisher taking its lease wins cleanly or retries.
        var actual=db.queryForList("SELECT state,attempts FROM outbox WHERE airport=? AND event_id=? FOR UPDATE",airport,event);
        if(actual.isEmpty())throw new ResponseStatusException(HttpStatus.NOT_FOUND,"本场未登记该待发事件");
        var saved=db.queryForList("""
            SELECT payload_hash,event_id,old_state,previous_attempts,recorded_at
            FROM delivery_retry_receipt WHERE airport=? AND request_id=?
            """,airport,key);
        if(!saved.isEmpty()) {
            var row=saved.getFirst();
            if(!hash.equals(row.get("payload_hash")))throw new ResponseStatusException(HttpStatus.CONFLICT,"操作编号已用于其他请求");
            return receipt(key,row);
        }
        var state=actual.getFirst();
        if(!input.state().equals(state.get("state"))||input.attempts()!=((Number)state.get("attempts")).intValue())
            throw new ResponseStatusException(HttpStatus.CONFLICT,"状态或尝试次数已变，请刷新");
        db.update("""
            INSERT INTO delivery_retry_receipt(airport,request_id,payload_hash,event_id,old_state,previous_attempts,reason,recorded_at)
            VALUES(?,?,?,?,?,?,?,UTC_TIMESTAMP(6))
            """,airport,key,hash,event,input.state(),input.attempts(),input.reason());
        db.update("""
            UPDATE outbox SET state='PENDING',attempts=0,lease_id=NULL,last_error=NULL,available_at=UTC_TIMESTAMP(6)
            WHERE airport=? AND event_id=?
            """,airport,event);
        var row=db.queryForMap("""
            SELECT event_id,old_state,previous_attempts,recorded_at FROM delivery_retry_receipt
            WHERE airport=? AND request_id=?
            """,airport,key);
        return receipt(key,row);
    }

    private static Receipt receipt(String key,Map<String,Object> row){
        Object raw=row.get("recorded_at");
        LocalDateTime recorded=raw instanceof java.sql.Timestamp ts?ts.toLocalDateTime():(LocalDateTime)raw;
        return new Receipt(key,row.get("event_id").toString(),row.get("old_state").toString(),
                ((Number)row.get("previous_attempts")).intValue(),recorded);
    }
}
