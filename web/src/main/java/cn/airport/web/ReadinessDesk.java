package cn.airport.web;

import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import org.springframework.core.io.support.PathMatchingResourcePatternResolver;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api/v1/readiness")
class ReadinessDesk {
    record Definition(String id, String group, String title, String purpose, String action) {}
    record Display(Definition report, LocalDate from, LocalDate through, List<String> columns,
                   List<List<String>> rows, boolean limited) {}
    private record Query(Definition definition, String sql) {}
    private final NamedParameterJdbcTemplate db;
    private final Map<String, Query> queries;
    private static final int MAX_ROWS = 200;

    ReadinessDesk(NamedParameterJdbcTemplate db) throws IOException {
        this.db = db;
        var resources = new PathMatchingResourcePatternResolver()
            .getResources("classpath*:/readiness/*.sql");
        var index = new LinkedHashMap<String, Query>();
        for (var resource : resources) {
            String file = Objects.requireNonNull(resource.getFilename());
            String id = file.substring(0, file.length() - 4);
            String source = resource.getContentAsString(StandardCharsets.UTF_8);
            String[] parts = source.strip().split("\n", 5);
            if (parts.length < 5 || !id.matches("[a-z0-9-]+")) {
                throw new IllegalStateException("Invalid report resource " + file);
            }
            var info = new Definition(id, header(parts[0]), header(parts[1]),
                header(parts[2]), header(parts[3]));
            String sql = parts[4].strip();
            if (!sql.contains(":airport") || sql.contains(";") || index.containsKey(id)) {
                throw new IllegalStateException("Invalid report definition " + file);
            }
            index.put(id, new Query(info, sql));
        }
        if (index.isEmpty()) throw new IllegalStateException("No readiness reports packaged");
        this.queries = Map.copyOf(index);
    }

    private static String header(String line) {
        if (!line.startsWith("-- ") || line.strip().length() < 4) {
            throw new IllegalStateException("Missing readiness report heading");
        }
        return line.substring(3).strip();
    }

    private static Access.User authorize(HttpServletRequest request) {
        var user = Access.user(request);
        if (!user.canDispatch() || !user.shift().isEmpty() || !user.role().isEmpty()) Access.forbid();
        return user;
    }

    @GetMapping
    public List<Definition> catalog(HttpServletRequest request) {
        authorize(request);
        return queries.values().stream().map(Query::definition)
            .sorted(Comparator.comparing(Definition::id)).toList();
    }

    @GetMapping("/{id}")
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ, timeout = 8)
    public Display report(HttpServletRequest request, @PathVariable String id,
                          @RequestParam LocalDate from, @RequestParam LocalDate through) {
        var user = authorize(request);
        Query query = queries.get(id);
        if (query == null) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "没有此核查项");
        long span = ChronoUnit.DAYS.between(from, through);
        if (span < 0 || span > 30 || from.getYear() < 2000 || through.getYear() > 2099) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "请选择 2000 至 2099 年内、最多连续 31 天的日期");
        }
        var args = new MapSqlParameterSource()
            .addValue("airport", user.airport())
            .addValue("start", from.atStartOfDay())
            .addValue("end", through.plusDays(1).atStartOfDay())
            .addValue("now", java.time.LocalDateTime.now(ZoneOffset.UTC));
        return db.query(query.sql() + "\nLIMIT " + (MAX_ROWS + 1), args, rs -> {
            var columns = new ArrayList<String>();
            for (int i = 1; i <= rs.getMetaData().getColumnCount(); i++) {
                columns.add(rs.getMetaData().getColumnLabel(i));
            }
            var rows = new ArrayList<List<String>>();
            boolean limited = false;
            while (rs.next()) {
                if (rows.size() == MAX_ROWS) {
                    limited = true;
                    break;
                }
                var row = new ArrayList<String>();
                for (int i = 1; i <= columns.size(); i++) {
                    row.add(rs.getString(i));
                }
                rows.add(row);
            }
            return new Display(query.definition(), from, through, columns, rows, limited);
        });
    }
}
