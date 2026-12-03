package cn.airport.engine;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.sql.Timestamp;
import java.time.*;
import java.time.format.DateTimeParseException;
import java.util.HexFormat;
import java.util.Map;

final class Values {
    private Values() {}
    static String text(Map<String,?> row,String field) {
        Object value=row.get(field);
        return value==null?null:value.toString();
    }
    static String required(Map<String,?> row,String field,int max) {
        String value=text(row,field);
        if(value==null || value.isBlank() || value.length()>max) throw DomainError.invalid("缺少或超长字段 "+field);
        return value;
    }
    static long version(Map<String,?> row,String field) {
        try { return Long.parseLong(required(row,field,20)); }
        catch(NumberFormatException e) { throw DomainError.invalid("版本格式错误 "+field); }
    }
    static LocalDateTime time(Map<String,?> row,String field) {
        Object raw=row.get(field);
        if(raw instanceof LocalDateTime t) return t;
        if(raw instanceof Timestamp t) return t.toLocalDateTime();
        String value=required(row,field,40).replace(' ','T');
        try { return OffsetDateTime.parse(value).withOffsetSameInstant(ZoneOffset.UTC).toLocalDateTime(); }
        catch(DateTimeParseException e) {
            try { return LocalDateTime.parse(value); }
            catch(DateTimeParseException bad) { throw DomainError.invalid("日期时间格式错误 "+field); }
        }
    }
    static String sha(String value) {
        try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8))); }
        catch(NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
    }
}
