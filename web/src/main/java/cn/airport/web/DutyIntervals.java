package cn.airport.web;

import java.time.Duration;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

/** Half-open UTC intervals. Durations are summed at second precision before conversion to minutes. */
final class DutyIntervals {
    record Span(LocalDateTime from, LocalDateTime until) {
        Span {
            if (!from.isBefore(until)) throw new IllegalArgumentException("empty or reversed interval");
        }
        long seconds() { return Duration.between(from,until).getSeconds(); }
        Span intersection(Span other) {
            var left=from.isAfter(other.from)?from:other.from;
            var right=until.isBefore(other.until)?until:other.until;
            return left.isBefore(right)?new Span(left,right):null;
        }
    }

    static List<Span> clip(List<Span> source,Span range) {
        var result=new ArrayList<Span>();
        for (var span:source) {
            var overlap=span.intersection(range);
            if (overlap!=null) result.add(overlap);
        }
        return result;
    }

    static List<Span> union(List<Span> spans) {
        var result=new ArrayList<Span>();
        spans.stream().sorted(Comparator.comparing(Span::from).thenComparing(Span::until)).forEach(span->{
            if (result.isEmpty() || result.getLast().until().isBefore(span.from())) {
                result.add(span);
                return;
            }
            var previous=result.getLast();
            if (previous.until().isBefore(span.until())) {
                result.set(result.size()-1,new Span(previous.from(),span.until()));
            }
        });
        return List.copyOf(result);
    }

    static List<Span> without(List<Span> periods,List<Span> removed) {
        var windows=union(periods);
        var blocked=union(removed);
        var rest=new ArrayList<Span>();
        int index=0;
        for (Span span:windows) {
            var cursor=span.from();
            while(index<blocked.size() && !blocked.get(index).until().isAfter(cursor)) index++;
            for (int i=index;i<blocked.size();i++) {
                var block=blocked.get(i);
                if (!block.from().isBefore(span.until())) break;
                if (block.from().isAfter(cursor)) rest.add(new Span(cursor,block.from()));
                if (block.until().isAfter(cursor)) cursor=block.until();
                if (!cursor.isBefore(span.until())) break;
            }
            if (cursor.isBefore(span.until())) rest.add(new Span(cursor,span.until()));
        }
        return List.copyOf(rest);
    }

    static long seconds(List<Span> spans) {
        return spans.stream().mapToLong(Span::seconds).sum();
    }
}
