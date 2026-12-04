package cn.airport.engine;

import java.util.ArrayList;
import java.util.List;

/** Strict CSV reader. Record counts and diagnostics refer to physical line numbers. */
final class ReferenceCsv {
    record Row(int line, List<String> cells) {}
    private enum State { START, VALUE, QUOTED, AFTER_QUOTE }
    private static final int MAX_CHARS = 350_000;
    private static final int MAX_ROWS = 500;
    private static final int MAX_COLUMNS = 32;
    private static final int MAX_FIELD = 512;

    static List<Row> read(String content) {
        if (content == null || content.isBlank()) throw DomainError.invalid("请选择有内容的 CSV 文件");
        if (content.length() > MAX_CHARS) throw DomainError.invalid("单次最多提交 35 万字符");
        String input = content.startsWith("\uFEFF") ? content.substring(1) : content;
        var result = new ArrayList<Row>();
        var fields = new ArrayList<String>();
        var field = new StringBuilder();
        var state = State.START;
        int physicalLine = 1;
        int recordStart = 1;
        boolean hasRecord = false;
        for (int position = 0; position < input.length(); position++) {
            char c = input.charAt(position);
            if (c == '\0') throw invalid(physicalLine, "含有无效字符");
            boolean newline = c == '\n' || c == '\r';
            if (c == '\r' && position + 1 < input.length() && input.charAt(position + 1) == '\n') {
                position++;
            }
            if (newline) {
                if (state == State.QUOTED) {
                    append(field, '\n', physicalLine);
                } else {
                    if (hasRecord) finish(result, fields, field, recordStart);
                    hasRecord = false;
                    state = State.START;
                    recordStart = physicalLine + 1;
                }
                physicalLine++;
                continue;
            }
            hasRecord = true;
            if (state == State.QUOTED) {
                if (c == '"') state = State.AFTER_QUOTE;
                else append(field, c, physicalLine);
                continue;
            }
            if (c == ',') {
                flush(fields, field, physicalLine);
                state = State.START;
                continue;
            }
            if (c == '"') {
                if (state == State.START) state = State.QUOTED;
                else if (state == State.AFTER_QUOTE) {
                    append(field, '"', physicalLine);
                    state = State.QUOTED;
                } else throw invalid(physicalLine, "字段中间出现引号");
                continue;
            }
            if (state == State.AFTER_QUOTE) throw invalid(physicalLine, "闭合引号后只能接逗号或换行");
            append(field, c, physicalLine);
            state = State.VALUE;
        }
        if (state == State.QUOTED) throw invalid(recordStart, "引号未闭合");
        if (hasRecord) finish(result, fields, field, recordStart);
        if (result.size() < 2) throw DomainError.invalid("需要表头和至少一行资料");
        return List.copyOf(result);
    }

    private static void append(StringBuilder field, char c, int line) {
        if (field.length() >= MAX_FIELD) throw invalid(line, "单元格超过 512 字符");
        field.append(c);
    }

    private static void flush(List<String> fields, StringBuilder field, int line) {
        if (fields.size() >= MAX_COLUMNS) throw invalid(line, "列数超过 32");
        fields.add(field.toString());
        field.setLength(0);
    }

    private static void finish(List<Row> result, List<String> fields, StringBuilder field, int line) {
        if (result.size() > MAX_ROWS) throw invalid(line, "每次最多 500 行资料");
        flush(fields, field, line);
        result.add(new Row(line, List.copyOf(fields)));
        fields.clear();
    }

    static DomainError invalid(int line, String message) {
        return DomainError.invalid("第 " + line + " 行：" + message);
    }
}
