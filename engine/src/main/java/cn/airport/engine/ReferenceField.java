package cn.airport.engine;

import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.format.DateTimeParseException;
import java.util.Locale;
import java.util.regex.Pattern;

record ReferenceField(String name, String label, Kind kind, int min, int max, boolean optional) {
    enum Kind { CODE, TEXT, TIME, NUMBER, FLAG, DIRECTION }
    private static final Pattern KEY = Pattern.compile("[A-Za-z0-9][A-Za-z0-9_.:/-]*");

    static ReferenceField code(String name, String label, int length) {
        return new ReferenceField(name, label, Kind.CODE, 1, length, false);
    }
    static ReferenceField text(String name, String label, int length) {
        return new ReferenceField(name, label, Kind.TEXT, 1, length, false);
    }
    static ReferenceField number(String name, String label, int min, int max) {
        return new ReferenceField(name, label, Kind.NUMBER, min, max, false);
    }
    static ReferenceField time(String name, String label) {
        return new ReferenceField(name, label, Kind.TIME, 0, 0, false);
    }
    ReferenceField nullable() {
        return new ReferenceField(name, label, kind, min, max, true);
    }

    Object parse(String input) {
        String value = input.strip();
        if (value.isEmpty()) {
            if (optional) return null;
            throw DomainError.invalid(label + "不能为空");
        }
        return switch (kind) {
            case CODE -> {
                if (value.length() > max || !KEY.matcher(value).matches())
                    throw DomainError.invalid(label + "应是长度不超过 " + max + " 的业务编码");
                yield value;
            }
            case TEXT -> {
                if (value.length() > max || value.chars().anyMatch(Character::isISOControl))
                    throw DomainError.invalid(label + "过长或含控制字符");
                yield value;
            }
            case NUMBER -> {
                int n;
                try { n = Integer.parseInt(value); }
                catch (NumberFormatException ex) { throw DomainError.invalid(label + "必须为整数"); }
                if (n < min || n > max) throw DomainError.invalid(label + "须在 " + min + " 至 " + max + " 之间");
                yield n;
            }
            case TIME -> parseTime(value);
            case FLAG -> switch (value.toLowerCase(Locale.ROOT)) {
                case "true", "1" -> true;
                case "false", "0" -> false;
                default -> throw DomainError.invalid(label + "须为 true 或 false");
            };
            case DIRECTION -> {
                if (!value.equals("ARR") && !value.equals("DEP")) throw DomainError.invalid("方向须为 ARR 或 DEP");
                yield value;
            }
        };
    }

    private LocalDateTime parseTime(String value) {
        try {
            var utc = OffsetDateTime.parse(value).withOffsetSameInstant(ZoneOffset.UTC).toLocalDateTime();
            if (utc.getNano() != 0 || utc.getYear() < 2000 || utc.getYear() > 2099) {
                throw DomainError.invalid(label + "须精确到秒且位于 2000—2099 年");
            }
            return utc;
        } catch (DateTimeParseException ex) {
            throw DomainError.invalid(label + "需要包含时区，如 2026-12-04T08:00:00+08:00");
        }
    }

    String hint() {
        return switch (kind) {
            case CODE -> "业务编码，最多 " + max + " 字符";
            case TEXT -> "文字，最多 " + max + " 字符";
            case NUMBER -> "整数 " + min + " 至 " + max;
            case TIME -> "含时区的日期时间，精确到秒";
            case FLAG -> "true 或 false";
            case DIRECTION -> "ARR 进港，DEP 离港";
        };
    }
}
