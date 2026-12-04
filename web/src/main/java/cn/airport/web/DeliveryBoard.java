package cn.airport.web;

import jakarta.servlet.http.HttpServletRequest;
import java.time.Duration;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api/v1/delivery-board")
class DeliveryBoard {
    record Event(String event,String message,String flight,String number,String direction,String stand,
                 long revision,LocalDateTime received,String state,Integer attempts,String failure,
                 LocalDateTime available,LocalDateTime published,LocalDateTime consumed) {}
    record Timing(int samples,Long medianMs,Long p95Ms,Long maximumMs,int clockDisagreement) {}
    record Slice(LocalDateTime at,int received,int published,int consumed,int held) {}
    record Blocked(String event,String flight,long revision,String state,int attempts,String detail,LocalDateTime next) {}
    record Board(LocalDate day,LocalDateTime calculated,int seen,int confirmed,int consumed,int awaitingPublication,
                 int awaitingConsumption,int held,Timing toPublication,Timing toConsumption,
                 List<Slice> hours,List<Event> events,int totalEvents,boolean eventLimit,List<Blocked> attention,boolean attentionLimit) {}
    private final NamedParameterJdbcTemplate db;
    DeliveryBoard(NamedParameterJdbcTemplate db){this.db=db;}

    @GetMapping
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ,timeout=12)
    public Board read(HttpServletRequest request,@RequestParam LocalDate day,
                      @RequestParam(defaultValue="") String flightId) {
        var user=Access.user(request);
        if(!user.canDispatch()||!user.role().isEmpty()||!user.shift().isEmpty())Access.forbid();
        if(flightId.length()>64||day.getYear()<2000||day.getYear()>2099) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"日期或航段标识无效");
        }
        var args=new MapSqlParameterSource("airport",user.airport()).addValue("flight",flightId)
            .addValue("from",day.atStartOfDay()).addValue("until",day.plusDays(1).atStartOfDay());
        var events=db.query("""
            SELECT e.event_id,e.message_id,e.flight_id,e.flight_no,e.direction,e.stand,e.revision,e.updated_at,
                   o.state,o.attempts,o.last_error,o.available_at,o.published_at,i.applied_at
            FROM flight_event e
            LEFT JOIN outbox o ON o.event_id=e.event_id AND o.airport=e.airport AND o.flight_id=e.flight_id
            LEFT JOIN engine_inbox i ON i.event_id=e.event_id AND i.flight_id=e.flight_id AND i.revision=e.revision
            WHERE e.airport=:airport AND e.updated_at>=:from AND e.updated_at<:until
              AND (:flight='' OR e.flight_id=:flight)
            ORDER BY e.updated_at DESC,e.event_id LIMIT 10001
            """,args,(rs,n)->new Event(rs.getString(1),rs.getString(2),rs.getString(3),rs.getString(4),
                rs.getString(5),rs.getString(6),rs.getLong(7),rs.getObject(8,LocalDateTime.class),
                rs.getString(9),rs.getObject(10,Integer.class),rs.getString(11),rs.getObject(12,LocalDateTime.class),
                rs.getObject(13,LocalDateTime.class),rs.getObject(14,LocalDateTime.class)));
        if(events.size()>10000) {
            throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY,"该日超过一万条修订，请输入航段标识缩小范围");
        }
        var attention=db.query("""
            SELECT o.event_id,o.flight_id,o.revision,o.state,o.attempts,o.last_error,o.available_at
            FROM outbox o
            WHERE o.airport=:airport AND (:flight='' OR o.flight_id=:flight)
              AND (o.state='HELD' OR (o.state='PENDING' AND o.last_error IS NOT NULL)
                   OR (o.state='LEASED' AND o.available_at<UTC_TIMESTAMP(6)))
            ORDER BY CASE WHEN o.state='HELD' THEN 0 ELSE 1 END,o.available_at,o.event_id LIMIT 101
            """,args,(rs,n)->new Blocked(rs.getString(1),rs.getString(2),rs.getLong(3),rs.getString(4),
                rs.getInt(5),rs.getString(6),rs.getObject(7,LocalDateTime.class)));
        int confirmed=0,consumed=0,awaitingPublication=0,awaitingConsumption=0,held=0;
        List<Long> sendTimes=new ArrayList<>(),endTimes=new ArrayList<>();
        int[][] hours=new int[24][4];
        for (var event:events){
            int hour=event.received().getHour();
            hours[hour][0]++;
            if(event.published()!=null){
                confirmed++;hours[hour][1]++;
                sendTimes.add(Duration.between(event.received(),event.published()).toMillis());
            } else awaitingPublication++;
            if(event.consumed()!=null){
                consumed++;hours[hour][2]++;
                endTimes.add(Duration.between(event.received(),event.consumed()).toMillis());
            } else if(event.published()!=null)awaitingConsumption++;
            if("HELD".equals(event.state())){held++;hours[hour][3]++;}
        }
        var slices=new ArrayList<Slice>();
        for(int hour=0;hour<24;hour++)slices.add(new Slice(day.atTime(hour,0),
            hours[hour][0],hours[hour][1],hours[hour][2],hours[hour][3]));
        return new Board(day,LocalDateTime.now(ZoneOffset.UTC),events.size(),confirmed,consumed,awaitingPublication,
            awaitingConsumption,held,timing(sendTimes),timing(endTimes),slices,
            events.subList(0,Math.min(events.size(),200)),events.size(),events.size()>200,
            attention.subList(0,Math.min(100,attention.size())),attention.size()>100);
    }

    static Timing timing(List<Long> samples) {
        List<Long> accepted=samples.stream().filter(value->value>=0).sorted().toList();
        int n=accepted.size(),skew=samples.size()-n;
        if(n==0)return new Timing(0,null,null,null,skew);
        return new Timing(n,accepted.get((n-1)/2),accepted.get((int)Math.ceil(n*.95)-1),accepted.getLast(),skew);
    }
}
