package cn.airport.engine;

import static cn.airport.engine.Values.*;
import java.io.IOException;
import java.util.Map;
import com.rabbitmq.client.Channel;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.dao.DataAccessException;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import tools.jackson.databind.ObjectMapper;

@Component
class FlightConsumer {
    private final FlightProcessor processor;
    private final ObjectMapper json;
    private final Store s;
    FlightConsumer(FlightProcessor processor,ObjectMapper json,Store s) {this.processor=processor;this.json=json;this.s=s;}
    @RabbitListener(queues="airport.flight.v1")
    public void receive(Message message,Channel channel) throws IOException, InterruptedException {
        long tag=message.getMessageProperties().getDeliveryTag();
        try {
            Map<?,?> raw;
            try {
                if(message.getBody().length>16384) throw DomainError.invalid("消息过长");
                raw=json.readValue(message.getBody(),Map.class);
                if(raw==null) throw DomainError.invalid("消息体为空");
                @SuppressWarnings("unchecked") Map<String,Object> body=(Map<String,Object>)raw;
                long schema=version(body,"schemaVersion");
                if((schema!=1 && schema!=2) || version(body,"legRevision")<1) throw DomainError.invalid("消息版本无效");
                if (schema==2) verifySource(body);
                processor.apply(required(body,"airport",8),required(body,"flightId",64),
                    required(body,"eventId",36),version(body,"legRevision"));
            } catch(DomainError | tools.jackson.core.JacksonException e) {
                processor.quarantine("INVALID_ENVELOPE",e instanceof DomainError ? e.getMessage():"消息 JSON 不合法");
            }
        } catch(DataAccessException e) {
            // Back off while preserving delivery. No ACK can occur before the database transaction commits.
            Thread.sleep(1000);
            channel.basicNack(tag,false,true);
            return;
        }
        channel.basicAck(tag,false);
    }
    private void verifySource(Map<String,Object> envelope) {
        String event=required(envelope,"eventId",36);
        var row=s.one("""
            SELECT e.message_id,e.source_version,r.content_hash,
                DATE_FORMAT(COALESCE(e.estimated_at,e.scheduled_at),'%Y-%m-%dT%H:%i:%s.%fZ') AS business_at
            FROM flight_event e JOIN acdm_receipt r ON r.message_id=e.message_id
            WHERE e.event_id=?
            """,event);
        if(row==null || !required(envelope,"sourceMessage",96).equals(row.get("message_id"))
           || version(envelope,"sourceVersion")!=version(row,"source_version")
           || !required(envelope,"contentSha256",64).equals(row.get("content_hash"))
           || !required(envelope,"businessAt",40).equals(row.get("business_at"))) {
            throw DomainError.invalid("消息来源、摘要或业务时刻与入库事实不一致："+event);
        }
    }

    @Scheduled(fixedDelay=5000)
    public void recoverGap() {
        for(var row:s.db.queryForList("SELECT * FROM engine_pending WHERE next_try<=UTC_TIMESTAMP() ORDER BY next_try LIMIT 32")) {
            processor.apply(text(row,"airport"),text(row,"flight_id"),text(row,"event_id"),version(row,"revision"));
        }
    }
}
