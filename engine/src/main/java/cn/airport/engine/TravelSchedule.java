package cn.airport.engine;

import java.time.LocalDateTime;
import java.util.List;
import org.springframework.stereotype.Component;

@Component
class TravelSchedule {
    private final Store store;

    TravelSchedule(Store store) {
        this.store = store;
    }

    DirectedTransfer.Leg resolve(String airport, String from, String to,
                                 LocalDateTime ready, LocalDateTime due) {
        var base = store.one("""
            SELECT minutes_needed
            FROM transfer_time
            WHERE airport = ? AND from_stand = ? AND to_stand = ?
            """, airport, from, to);
        if (base == null) {
            return DirectedTransfer.evaluate(from, to, ready, due, null, List.of());
        }
        int minutes = ((Number) base.get("minutes_needed")).intValue();
        var windows = store.db.query("""
            SELECT starts_at, ends_at, minutes_needed, notice
            FROM transfer_window
            WHERE airport = ?
              AND from_stand = ?
              AND to_stand = ?
              AND ends_at > ?
              AND starts_at <= ?
            ORDER BY starts_at, ends_at
            """, (rs, index) -> new DirectedTransfer.Window(
                rs.getObject("starts_at", LocalDateTime.class),
                rs.getObject("ends_at", LocalDateTime.class),
                rs.getObject("minutes_needed", Integer.class),
                rs.getString("notice")
            ), airport, from, to, ready, due.isBefore(ready) ? ready : due);
        return DirectedTransfer.evaluate(from, to, ready, due, minutes, windows);
    }
}
