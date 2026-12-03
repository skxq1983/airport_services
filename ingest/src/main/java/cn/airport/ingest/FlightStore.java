package cn.airport.ingest;

import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class FlightStore {
    public record Receipt(String disposition, boolean duplicate, String flightId, Long legRevision, String eventId) {}
    private record Intake(String hash,String disposition,String flightId, Long revision,String eventId) {}
    private record Flight(String airport,String flightNo,String direction,LocalDate day,String stand,
                          LocalDateTime scheduled,LocalDateTime estimated,String status) {}
    private record Current(long revision,long sourceVersion,Flight details) {}
    private final JdbcTemplate db;

    public FlightStore(JdbcTemplate db) { this.db=db; }

    static String digest(byte[] raw) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(raw));
        } catch (NoSuchAlgorithmException ex) { throw new IllegalStateException(ex); }
    }

    void quarantine(byte[] raw,String reason) {
        db.update("INSERT INTO acdm_quarantine(reason,content_hash,raw_xml) VALUES(?,?,?)",reason,digest(raw),raw);
    }

    @Transactional
    public Receipt receive(FlightMessage message,byte[] raw) {
        // A stable lock also serializes first creation, when no flight_current row exists yet.
        lockFlight(message.flightId());
        String hash = digest(raw);
        db.update("""
            INSERT INTO acdm_receipt(message_id, flight_id, source_version, content_hash, raw_xml, disposition)
            VALUES(?,?,?,?,?,'NEW') ON DUPLICATE KEY UPDATE message_id=acdm_receipt.message_id
            """,message.messageId(),message.flightId(),message.sourceVersion(),hash,raw);
        Intake prior = db.queryForObject("""
            SELECT content_hash,disposition,flight_id,revision,event_id FROM acdm_receipt
            WHERE message_id=? FOR UPDATE
            """,(rs,n)->new Intake(rs.getString(1),rs.getString(2),rs.getString(3),
                                   rs.getObject(4,Long.class),rs.getString(5)),message.messageId());
        if (!hash.equals(prior.hash())) {
            // A matching source message key alone is never authority to expose another site's data.
            String owner=null;
            if (prior.flightId().equals(message.flightId())) {
                var airports=db.queryForList("SELECT airport FROM flight_current WHERE flight_id=? FOR SHARE",
                        String.class,message.flightId());
                if (!airports.isEmpty()) owner=reviewAirport(airports.getFirst(),message.fields().get("Airport"));
            }
            db.update("""
                INSERT INTO acdm_quarantine(reason,content_hash,raw_xml,review_airport,flight_id,source_version)
                VALUES('MESSAGE_ID_COLLISION',?,?,?,?,?)
                """,hash,raw,owner,message.flightId(),message.sourceVersion());
            return new Receipt("CONFLICT",false,message.flightId(),null,null);
        }
        if (!prior.disposition().equals("NEW"))
            return new Receipt(prior.disposition(),true,prior.flightId(),prior.revision(),prior.eventId());
        Receipt result = apply(message,raw);
        if ("APPLIED".equals(result.disposition()) || "UNCHANGED".equals(result.disposition()))
            drainLocked(message.flightId());
        return result;
    }

    private void lockFlight(String flightId) {
        db.update("""
            INSERT INTO acdm_leg_guard(flight_id) VALUES(?)
            ON DUPLICATE KEY UPDATE flight_id=acdm_leg_guard.flight_id
            """,flightId);
        db.queryForObject("SELECT flight_id FROM acdm_leg_guard WHERE flight_id=? FOR UPDATE",String.class,flightId);
    }

    @Transactional
    public void continueWaiting(String flightId) {
        lockFlight(flightId);
        drainLocked(flightId);
    }

    private void drainLocked(String flightId) {
        // A snapshot may supersede older missing deltas. Later deltas still require their predecessor.
        for (int i=0;i<24;i++) {
            List<byte[]> ready=db.query("""
                SELECT r.raw_xml FROM acdm_receipt r JOIN flight_current f ON f.flight_id=r.flight_id
                WHERE r.flight_id=? AND r.disposition='WAITING' AND r.source_version <= f.source_version+1
                ORDER BY r.source_version, r.received_at, r.message_id LIMIT 1 FOR UPDATE
                """,(rs,n)->rs.getBytes(1),flightId);
            if (ready.isEmpty()) return;
            byte[] raw=ready.getFirst();
            apply(FlightMessage.parse(raw),raw);
        }
    }

    private Receipt apply(FlightMessage msg,byte[] raw) {
        List<Current> rows = db.query("SELECT * FROM flight_current WHERE flight_id=? FOR UPDATE",
                (rs,n)->new Current(rs.getLong("revision"),rs.getLong("source_version"),readFlight(rs)),msg.flightId());
        Current current = rows.isEmpty()?null:rows.getFirst();
        long sourceVersion = current == null ? 0 : current.sourceVersion();
        Long revision = current == null ? null : current.revision();
        String local = current==null?null:reviewAirport(current.details().airport(),msg.fields().get("Airport"));
        if (current!=null && local==null) {
            quarantine(raw,"FLIGHT_AIRPORT_COLLISION");
            return saveResult(msg,"CONFLICT",revision,null);
        }
        if (msg.sourceVersion() < sourceVersion) return saveResult(msg,"STALE",revision,null);
        if (msg.patch() && (current==null || msg.sourceVersion()>sourceVersion+1))
            return saveResult(msg,"WAITING",null,null,local);
        Flight old = current==null?null:current.details();
        Flight next = compose(msg,old);
        if (old!=null && old.equals(next)) {
            db.update("UPDATE flight_current SET source_version=? WHERE flight_id=?",msg.sourceVersion(),msg.flightId());
            return saveResult(msg,"UNCHANGED",revision,null);
        }
        if (msg.sourceVersion()==sourceVersion) {
            quarantine(raw,"SOURCE_VERSION_COLLISION");
            return saveResult(msg,"CONFLICT",revision,null,local);
        }
        long newRevision = revision==null?1:revision+1;
        String eventId=UUID.randomUUID().toString();
        if (current==null) {
            db.update("""
                INSERT INTO flight_current(airport,flight_no,direction,operation_date,stand,scheduled_at,
                    estimated_at,status,revision,source_version,flight_id,updated_at)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP(6))
                """,values(next,newRevision,msg));
        } else {
            db.update("""
                UPDATE flight_current SET airport=?,flight_no=?,direction=?,operation_date=?,stand=?,
                    scheduled_at=?,estimated_at=?,status=?,revision=?,source_version=?,updated_at=UTC_TIMESTAMP(6)
                WHERE flight_id=?
                """,values(next,newRevision,msg));
        }
        db.update("""
            INSERT INTO flight_event(event_id,message_id,flight_id,revision,source_version,airport,
                  flight_no,direction,operation_date,stand,scheduled_at,estimated_at,status,updated_at)
            SELECT ?,?,flight_id,revision,source_version,airport,flight_no,direction,operation_date,stand,
                  scheduled_at,estimated_at,status,updated_at FROM flight_current WHERE flight_id=?
            """,eventId,msg.messageId(),msg.flightId());
        db.update("INSERT INTO outbox(event_id,flight_id,revision,airport) VALUES(?,?,?,?)",
                eventId,msg.flightId(),newRevision,next.airport());
        List<LocalDate> dates = new ArrayList<>(List.of(next.day()));
        if (old!=null && !old.day().equals(next.day())) dates.add(old.day());
        dates.sort(LocalDate::compareTo);
        for (var date : dates)
            db.update("""
                INSERT INTO flight_query_version(airport,operation_date,revision) VALUES(?,?,1)
                ON DUPLICATE KEY UPDATE revision=revision+1
                """,next.airport(),date);
        return saveResult(msg,"APPLIED",newRevision,eventId);
    }

    private Receipt saveResult(FlightMessage msg,String state,Long rev,String eventId) {
        return saveResult(msg,state,rev,eventId,null);
    }

    private Receipt saveResult(FlightMessage msg,String state,Long rev,String eventId,String reviewAirport) {
        db.update("UPDATE acdm_receipt SET disposition=?,revision=?,event_id=?,review_airport=? WHERE message_id=?",
                state,rev,eventId,reviewAirport,msg.messageId());
        return new Receipt(state,false,msg.flightId(),rev,eventId);
    }

    static String reviewAirport(String currentAirport,String givenAirport) {
        return currentAirport!=null && (givenAirport==null || givenAirport.equals(currentAirport))?currentAirport:null;
    }

    private static Object[] values(Flight f,long revision,FlightMessage msg) {
        return new Object[]{f.airport(),f.flightNo(),f.direction(),f.day(),f.stand(),f.scheduled(),
                f.estimated(),f.status(),revision,msg.sourceVersion(),msg.flightId()};
    }

    private static Flight readFlight(ResultSet rs) throws SQLException {
        return new Flight(rs.getString("airport"),rs.getString("flight_no"),rs.getString("direction"),
                rs.getObject("operation_date",LocalDate.class),rs.getString("stand"),
                rs.getObject("scheduled_at",LocalDateTime.class),rs.getObject("estimated_at",LocalDateTime.class),
                rs.getString("status"));
    }

    private static Flight compose(FlightMessage msg,Flight stored) {
        Flight old=msg.patch()?stored:null;
        Map<String,String> fields=msg.fields();
        return new Flight(fields.getOrDefault("Airport",old==null?null:old.airport()),
                fields.getOrDefault("FlightNo",old==null?null:old.flightNo()),
                fields.getOrDefault("Direction",old==null?null:old.direction()),
                fields.containsKey("OperationDate")?LocalDate.parse(fields.get("OperationDate")):old.day(),
                fields.getOrDefault("Stand",old==null?null:old.stand()),
                time(fields,"ScheduledAt",old==null?null:old.scheduled()),
                time(fields,"EstimatedAt",old==null?null:old.estimated()),
                fields.getOrDefault("Status",old==null?null:old.status()));
    }

    private static LocalDateTime time(Map<String,String> fields,String key,LocalDateTime fallback) {
        if (!fields.containsKey(key)) return fallback;
        return fields.get(key).isEmpty()?null:LocalDateTime.parse(fields.get(key));
    }
}
