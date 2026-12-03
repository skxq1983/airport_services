package cn.airport.ingest;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.core.MessageDeliveryMode;
import org.springframework.amqp.core.MessageProperties;
import org.springframework.amqp.rabbit.connection.CorrelationData;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;

@Component
public class OutboxPublisher {
    private static final Logger log=LoggerFactory.getLogger(OutboxPublisher.class);
    private record Pending(String eventId,String flightId,long revision,String airport,int attempts,String leaseId) {}
    private final JdbcTemplate db;
    private final TransactionTemplate transactions;
    private final RabbitTemplate rabbit;
    private final FlightStore store;

    public OutboxPublisher(JdbcTemplate db, TransactionTemplate transactions, RabbitTemplate rabbit, FlightStore store) {
        this.db=db; this.transactions=transactions; this.rabbit=rabbit; this.store=store;
    }

    @Scheduled(fixedDelayString="${OUTBOX_POLL_MS:250}")
    public void sendDue() {
        for (int i=0;i<32;i++) {
            Pending item=transactions.execute(state->claim());
            if (item==null) break;
            try {
                publish(item);
            } catch (InterruptedException ex) {
                Thread.currentThread().interrupt();
                return; // the lease expires if shutdown interrupts a confirm
            } catch (Exception ex) {
                int delay=Math.min(60,1<<Math.min(6,item.attempts()));
                db.update("""
                    UPDATE outbox SET state='PENDING',lease_id=NULL,last_error=?,
                        available_at=TIMESTAMPADD(SECOND,?,UTC_TIMESTAMP(6))
                    WHERE event_id=? AND lease_id=?
                    """,ex.getClass().getSimpleName(),delay,item.eventId(),item.leaseId());
                log.warn("Publish pending eventId={} attempts={} cause={}",item.eventId(),item.attempts(),ex.getClass().getSimpleName());
                break;
            }
        }
    }

    private Pending claim() {
        String lease=UUID.randomUUID().toString();
        List<Pending> rows=db.query("""
            SELECT event_id,flight_id,revision,airport,attempts FROM outbox
            WHERE state IN ('PENDING','LEASED') AND available_at<=UTC_TIMESTAMP(6)
            ORDER BY available_at,flight_id,revision LIMIT 1 FOR UPDATE SKIP LOCKED
            """,(rs,n)->new Pending(rs.getString(1),rs.getString(2),rs.getLong(3),rs.getString(4),rs.getInt(5)+1,lease));
        if (rows.isEmpty()) return null;
        Pending item=rows.getFirst();
        db.update("""
            UPDATE outbox SET state='LEASED',lease_id=?,attempts=attempts+1,
                available_at=TIMESTAMPADD(SECOND,30,UTC_TIMESTAMP(6)) WHERE event_id=?
            """,lease,item.eventId());
        return item;
    }

    private void publish(Pending item) throws Exception {
        // Event and airport identifiers come from UUIDs and restricted ASCII protocol identifiers.
        String json="""
            {"schemaVersion":1,"eventId":"%s","flightId":"%s","legRevision":%d,"airport":"%s"}
            """.formatted(item.eventId(),item.flightId(),item.revision(),item.airport()).strip();
        MessageProperties props=new MessageProperties();
        props.setMessageId(item.eventId());
        props.setContentType("application/json");
        props.setContentEncoding("UTF-8");
        props.setDeliveryMode(MessageDeliveryMode.PERSISTENT);
        CorrelationData correlation=new CorrelationData(item.leaseId());
        Message message=new Message(json.getBytes(StandardCharsets.UTF_8),props);
        rabbit.send("", IngestApplication.FLIGHT_QUEUE,message,correlation);
        CorrelationData.Confirm confirm=correlation.getFuture().get(8,TimeUnit.SECONDS);
        if (!confirm.ack() || correlation.getReturned()!=null) throw new IllegalStateException("not routed and confirmed");
        db.update("""
            UPDATE outbox SET state='PUBLISHED',published_at=UTC_TIMESTAMP(6),lease_id=NULL,last_error=NULL
            WHERE event_id=? AND lease_id=?
            """,item.eventId(),item.leaseId());
    }

    @Scheduled(fixedDelayString="${PATCH_POLL_MS:3000}")
    public void drainBacklog() {
        List<String> ids=db.queryForList("""
            SELECT DISTINCT r.flight_id FROM acdm_receipt r
            JOIN flight_current f ON r.flight_id=f.flight_id
            WHERE r.disposition='WAITING' AND r.source_version <= f.source_version+1
            ORDER BY r.flight_id LIMIT 32
            """,String.class);
        for (String id : ids) store.continueWaiting(id);
    }
}
