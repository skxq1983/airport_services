package cn.airport.ingest;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

@Service
class SourceReceipts {
    record Key(String messageId,String sha256) {}
    record Manifest(List<Key> messages) {}
    record Progress(String messageId,String disposition,String flightId,Long legRevision,String eventId,
                    String publication,LocalDateTime receivedAt,LocalDateTime publishedAt,LocalDateTime consumedAt) {}
    record Result(List<Progress> messages,Map<String,Integer> totals) {}
    private record Fact(byte[] hash,Progress progress) {}
    private final NamedParameterJdbcTemplate db;
    SourceReceipts(NamedParameterJdbcTemplate db){this.db=db;}

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Result find(Manifest manifest) {
        if(manifest==null || manifest.messages()==null || manifest.messages().isEmpty() || manifest.messages().size()>100)
            throw invalid("每批查询 1 至 100 个接入回执");
        var requested=new LinkedHashMap<String,byte[]>();
        for(var key:manifest.messages()) {
            if(key==null || key.messageId()==null || key.messageId().isBlank() || key.messageId().length()>96 ||
               key.sha256()==null || !key.sha256().matches("[a-fA-F0-9]{64}"))throw invalid("需要报文编号和原文 SHA-256");
            byte[] value=HexFormat.of().parseHex(key.sha256());
            if(requested.putIfAbsent(key.messageId(),value)!=null)throw invalid("同一查询不能重复列出报文编号");
        }
        var facts=new LinkedHashMap<String,Fact>();
        db.query("""
            SELECT r.message_id,r.content_hash,r.disposition,r.flight_id,r.revision,r.event_id,
                   o.state,r.received_at,o.published_at,i.applied_at
            FROM acdm_receipt r LEFT JOIN outbox o ON o.event_id=r.event_id AND o.flight_id=r.flight_id
            LEFT JOIN engine_inbox i ON i.event_id=r.event_id AND i.flight_id=r.flight_id AND i.revision=r.revision
            WHERE r.message_id IN (:ids)
            """,new MapSqlParameterSource("ids",requested.keySet()),
            (org.springframework.jdbc.core.RowCallbackHandler) rs->{
                var progress=new Progress(rs.getString(1),rs.getString(3),rs.getString(4),
                    rs.getObject(5,Long.class),rs.getString(6),rs.getString(7),time(rs,8),time(rs,9),time(rs,10));
                facts.put(progress.messageId(),new Fact(HexFormat.of().parseHex(rs.getString(2)),progress));
            });
        var rows=new ArrayList<Progress>();
        var summary=new LinkedHashMap<String,Integer>();
        for(var entry:requested.entrySet()) {
            var fact=facts.get(entry.getKey());
            Progress progress;
            if(fact!=null && MessageDigest.isEqual(entry.getValue(),fact.hash())) {
                progress=fact.progress();
            } else {
                progress=new Progress(entry.getKey(),"UNKNOWN",null,null,null,null,null,null,null);
            }
            rows.add(progress);
            summary.merge(progress.disposition(),1,Integer::sum);
        }
        return new Result(rows,summary);
    }

    private static LocalDateTime time(ResultSet rs,int column) throws SQLException {
        return rs.getObject(column,LocalDateTime.class);
    }
    private static ResponseStatusException invalid(String reason) {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST,reason);
    }
}
