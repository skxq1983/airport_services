package cn.airport.engine;

import java.time.Duration;
import java.time.LocalDateTime;
import java.util.List;
import java.util.TreeSet;

/** Evaluate the earliest achievable arrival without moving any existing assignment. */
final class DirectedTransfer {
    record Window(LocalDateTime start, LocalDateTime end, Integer minutes, String notice) {
        boolean appliesAt(LocalDateTime at) {
            return !at.isBefore(start) && at.isBefore(end);
        }

        boolean blocks(LocalDateTime departure, LocalDateTime arrival) {
            if (minutes != null) return false;
            return appliesAt(departure) || start.isBefore(arrival) && end.isAfter(departure);
        }
    }

    record Leg(String origin, String destination, LocalDateTime readyAt,
               LocalDateTime departAt, LocalDateTime arrivalAt, LocalDateTime dueAt,
               Integer travelMinutes, Long marginMinutes, String condition) {
        boolean feasible() {
            return arrivalAt != null && !arrivalAt.isAfter(dueAt);
        }
    }

    static Leg evaluate(String origin, String destination, LocalDateTime ready,
                        LocalDateTime due, Integer normalMinutes, List<Window> windows) {
        if (normalMinutes == null) {
            return new Leg(origin, destination, ready, null, null, due, null, null, "缺少有向通行资料");
        }
        // A later departure can arrive earlier when a speed restriction expires.
        // Within any segment the travel duration is constant. Testing its first instant suffices.
        var departures = new TreeSet<LocalDateTime>();
        departures.add(ready);
        for (var window : windows) {
            addDeparture(departures, window.start(), ready, due);
            addDeparture(departures, window.end(), ready, due);
        }

        Leg best = null;
        String blockedBy = "方向暂不可通行";
        for (var depart : departures) {
            Integer duration = null;
            String condition = "常态通行";
            for (var window : windows) {
                if (!window.appliesAt(depart) || window.minutes() == null) continue;
                if (duration == null || window.minutes() > duration) {
                    duration = window.minutes();
                    condition = window.notice();
                }
            }
            int minutes = duration == null ? normalMinutes : duration;
            var arrival = depart.plusMinutes(minutes);
            boolean blocked = false;
            for (var window : windows) {
                if (window.blocks(depart, arrival)) {
                    blocked = true;
                    blockedBy = window.notice();
                    break;
                }
            }
            if (blocked) continue;
            if (best == null || arrival.isBefore(best.arrivalAt())) {
                long seconds = Duration.between(arrival, due).getSeconds();
                best = new Leg(origin, destination, ready, depart, arrival, due,
                        minutes, Math.floorDiv(seconds, 60), condition);
            }
        }
        if (best != null) return best;
        return new Leg(origin, destination, ready, null, null, due, null, null, blockedBy);
    }

    private static void addDeparture(TreeSet<LocalDateTime> times, LocalDateTime point,
                                     LocalDateTime ready, LocalDateTime due) {
        if (point.isAfter(ready) && !point.isAfter(due)) times.add(point);
    }
}
