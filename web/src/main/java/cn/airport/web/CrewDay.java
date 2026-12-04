package cn.airport.web;

import static cn.airport.web.DutyIntervals.*;
import jakarta.servlet.http.HttpServletRequest;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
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
@RequestMapping("/api/v1/crew-day")
class CrewDay {
    record Booking(String person,String task,String slot,String flight,String role,String stand,
                   String review,LocalDateTime from,LocalDateTime until) {}
    record Duty(String person,LocalDateTime from,LocalDateTime until,String place) {}
    record PersonDay(String id,String name,List<Duty> roster,List<Duty> absence,List<Booking> bookings,
                     long rosterMinutes,long availableMinutes,long bookedMinutes,long offDutyMinutes,
                     long doubleBookedMinutes,List<Span> free) {}
    record Demand(String slot,LocalDateTime from,LocalDateTime until,boolean filled,boolean review) {}
    record Bucket(LocalDateTime from,LocalDateTime until,int staff,int absent,int demand,int assigned,int review,int open) {}
    record Overview(LocalDate day,List<PersonDay> people,List<Bucket> periods) {}

    private final NamedParameterJdbcTemplate db;
    CrewDay(NamedParameterJdbcTemplate db) { this.db=db; }

    @GetMapping
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ,timeout=10)
    public Overview day(HttpServletRequest request,@RequestParam LocalDate day) {
        var user=Access.user(request);
        if(!user.canDispatch() || !user.shift().isEmpty() || !user.role().isEmpty()) Access.forbid();
        if(day.getYear()<2000 || day.getYear()>2099) throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"日期超出范围");
        Span range=new Span(day.atStartOfDay(),day.plusDays(1).atStartOfDay());
        var args=new MapSqlParameterSource("airport",user.airport())
            .addValue("start",range.from()).addValue("end",range.until());
        var roster=duties("""
            SELECT r.person_id,r.start_at,r.end_at,r.start_stand FROM roster r
            JOIN person_guard p ON p.person_id=r.person_id
            WHERE p.airport=:airport AND r.start_at<:end AND r.end_at>:start
            ORDER BY r.person_id,r.start_at LIMIT 5001
            """,args);
        var absent=duties("""
            SELECT a.person_id,a.start_at,a.end_at,a.reason FROM absence a
            JOIN person_guard p ON p.person_id=a.person_id
            WHERE p.airport=:airport AND a.start_at<:end AND a.end_at>:start
            ORDER BY a.person_id,a.start_at LIMIT 5001
            """,args);
        var bookings=db.query("""
            SELECT a.person_id,t.task_id,s.slot_id,f.flight_no,s.role_id,t.stand,a.review_reason,
                   t.start_at,t.end_at
            FROM task t JOIN flight_current f ON f.flight_id=t.flight_id AND f.airport=t.airport
            JOIN slot s ON s.task_id=t.task_id JOIN assignment a ON a.slot_id=s.slot_id
            WHERE t.airport=:airport AND t.status='ACTIVE' AND t.start_at<:end AND t.end_at>:start
            ORDER BY a.person_id,t.start_at,s.slot_id LIMIT 5001
            """,args,(rs,i)->new Booking(rs.getString(1),rs.getString(2),rs.getString(3),rs.getString(4),
                rs.getString(5),rs.getString(6),rs.getString(7),date(rs,8),date(rs,9)));
        var demand=db.query("""
            SELECT s.slot_id,t.start_at,t.end_at,
                   (a.slot_id IS NOT NULL AND a.review_reason IS NULL),a.review_reason IS NOT NULL
            FROM task t JOIN slot s ON s.task_id=t.task_id LEFT JOIN assignment a ON a.slot_id=s.slot_id
            WHERE t.airport=:airport AND t.status='ACTIVE' AND t.start_at<:end AND t.end_at>:start
            ORDER BY t.start_at,s.slot_id LIMIT 5001
            """,args,(rs,i)->new Demand(rs.getString(1),date(rs,2),date(rs,3),rs.getBoolean(4),rs.getBoolean(5)));
        bounded(roster);bounded(absent);bounded(bookings);bounded(demand);
        var all=new LinkedHashMap<String,Staff>();
        roster.forEach(r->all.computeIfAbsent(r.person(),Staff::new).roster.add(r));
        absent.forEach(r->all.computeIfAbsent(r.person(),Staff::new).absent.add(r));
        bookings.forEach(r->all.computeIfAbsent(r.person(),Staff::new).bookings.add(r));
        if(!all.isEmpty()) {
            args.addValue("people",all.keySet());
            db.query("SELECT person_id,person_name FROM person_guard WHERE airport=:airport AND person_id IN (:people)",
                args,(org.springframework.jdbc.core.RowCallbackHandler) rs->all.get(rs.getString(1)).name=rs.getString(2));
        }
        var result=all.values().stream().map(p->p.summarize(range))
            .sorted(Comparator.comparing(PersonDay::id)).toList();
        return new Overview(day,result,periods(range,result,demand));
    }

    private static LocalDateTime date(ResultSet rs,int col) throws SQLException {
        return rs.getObject(col,LocalDateTime.class);
    }
    private List<Duty> duties(String sql,MapSqlParameterSource args) {
        return db.query(sql,args,(rs,i)->new Duty(rs.getString(1),date(rs,2),date(rs,3),rs.getString(4)));
    }
    private static void bounded(List<?> list) {
        if(list.size()>5000) throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY,"单日明细超过 5000 条，需按班次核查");
    }
    private static List<Span> spans(List<Duty> duties,Span range) {
        return clip(duties.stream().map(d->new Span(d.from(),d.until())).toList(),range);
    }

    private static final class Staff {
        final String id;
        String name;
        final List<Duty> roster=new ArrayList<>();
        final List<Duty> absent=new ArrayList<>();
        final List<Booking> bookings=new ArrayList<>();
        Staff(String id){this.id=id;name=id;}
        PersonDay summarize(Span range) {
            var on=union(spans(roster,range));
            var available=without(on,spans(absent,range));
            var bookedRaw=clip(bookings.stream().map(b->new Span(b.from(),b.until())).toList(),range);
            var booked=union(bookedRaw);
            long bookedSeconds=seconds(booked);
            return new PersonDay(id,name,roster,absent,bookings,
                seconds(on)/60,seconds(available)/60,bookedSeconds/60,
                seconds(without(booked,available))/60,
                (seconds(bookedRaw)-bookedSeconds)/60,without(available,booked));
        }
    }

    private static List<Bucket> periods(Span range,List<PersonDay> staff,List<Demand> slots) {
        var result=new ArrayList<Bucket>();
        for (LocalDateTime from=range.from();from.isBefore(range.until());from=from.plusMinutes(30)) {
            LocalDateTime until=from.plusMinutes(30);
            // Point-in-time counts at the beginning of each half hour, not a sum of overlapping shifts.
            final LocalDateTime at=from;
            int roster=0,away=0,required=0,assigned=0,review=0;
            for (var person:staff) {
                boolean on=person.roster().stream().anyMatch(r->contains(r.from(),r.until(),at));
                if (!on) continue;
                roster++;
                if(person.absence().stream().anyMatch(r->contains(r.from(),r.until(),at))) away++;
            }
            for (var slot:slots) {
                if(!contains(slot.from(),slot.until(),at)) continue;
                required++;
                if(slot.filled())assigned++;
                if(slot.review())review++;
            }
            result.add(new Bucket(at,until,roster-away,away,required,assigned,review,required-assigned));
        }
        return result;
    }
    private static boolean contains(LocalDateTime start,LocalDateTime end,LocalDateTime point) {
        return !point.isBefore(start) && point.isBefore(end);
    }
}
