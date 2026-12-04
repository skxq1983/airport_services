package cn.airport.engine;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

record ReferenceBatch(ReferenceType type, List<Entry> entries) {
    record Entry(int line, Map<String,Object> values) {
        String text(String field) {
            return (String) values.get(field);
        }
        LocalDateTime instant(String field) {
            return (LocalDateTime) values.get(field);
        }
        void range(String start, String end) {
            if (!instant(start).isBefore(instant(end))) fail("终止时刻须晚于起始时刻");
        }
        void fail(String message) {
            throw ReferenceCsv.invalid(line,message);
        }
    }

    static ReferenceBatch parse(ReferenceType type, String csv) {
        List<ReferenceCsv.Row> rows = ReferenceCsv.read(csv);
        var header = rows.getFirst().cells().stream().map(String::strip).toList();
        var names = type.names();
        if (header.size() != names.size() || !new HashSet<>(header).equals(new HashSet<>(names))) {
            throw DomainError.invalid("列名须完整且唯一：" + String.join(",",names));
        }
        List<Entry> entries = new ArrayList<>();
        var keys = new HashMap<List<Object>,Integer>();
        for (var row : rows.subList(1,rows.size())) {
            if (row.cells().size() != header.size()) throw ReferenceCsv.invalid(row.line(),"列数与表头不一致");
            var values = new LinkedHashMap<String,Object>();
            try {
                for (var spec : type.fields) {
                    values.put(spec.name(),spec.parse(row.cells().get(header.indexOf(spec.name()))));
                }
            } catch (DomainError invalid) {
                throw ReferenceCsv.invalid(row.line(),invalid.getMessage());
            }
            var key = type.keys.stream().map(values::get).toList();
            Integer first = keys.putIfAbsent(key,row.line());
            if (first != null) throw ReferenceCsv.invalid(row.line(),"业务键与第 " + first + " 行重复");
            var entry = new Entry(row.line(),values);
            switch (type) {
                case ROSTER -> entry.range("start_at","end_at");
                case QUALIFICATIONS, TEMPLATES -> entry.range("valid_from","valid_until");
                case NOTICES -> entry.range("starts_at","ends_at");
                default -> { }
            }
            entries.add(entry);
        }
        return new ReferenceBatch(type,entries);
    }
}
