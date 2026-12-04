package cn.airport.ingest;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.LinkedHashMap;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/** Small bounded archives for a source's replay or first link rehearsal. */
final class FlightBatch {
    static final int MAX_COMPRESSED=2*1024*1024;
    private static final int MAX_INFLATED=4*1024*1024;
    private static final int MAX_FILES=100;
    private static final Pattern FILE=Pattern.compile("[\\p{L}\\p{N}][\\p{L}\\p{N}._ -]{0,110}\\.xml",Pattern.CASE_INSENSITIVE);

    record Entry(String file,byte[] content,String sha256,FlightMessage message,String issue) {}
    record Line(String file,String sha256,String messageId,String flightId,Long sourceVersion,
                String disposition,boolean duplicate,Long revision,String eventId,String reason) {}
    record Result(String archiveSha256,boolean submitted,List<Line> lines,Map<String,Integer> totals) {}

    static List<Entry> read(byte[] archive) {
        int expected=directoryCount(archive);
        var entries=new ArrayList<Entry>();
        var names=new HashSet<String>();
        var ids=new LinkedHashMap<String,String>();
        int inflated=0;
        try(var stream=new ZipInputStream(new ByteArrayInputStream(archive))) {
            ZipEntry file;
            while((file=stream.getNextEntry())!=null) {
                String name=file.getName();
                if(file.isDirectory() || !FILE.matcher(name).matches()) {
                    throw new IllegalArgumentException("压缩包请仅放置根目录的 XML 文件");
                }
                if(!names.add(name.toLowerCase(java.util.Locale.ROOT))) {
                    throw new IllegalArgumentException("包内文件重名："+name);
                }
                if(entries.size()==MAX_FILES) throw new IllegalArgumentException("每批最多 100 份报文");
                byte[] raw=stream.readNBytes(FlightMessage.MAX_BYTES+1);
                inflated+=raw.length;
                if(raw.length>FlightMessage.MAX_BYTES || inflated>MAX_INFLATED) {
                    throw new IllegalArgumentException("单份或整批解压后的报文超过接入上限");
                }
                stream.closeEntry();
                String hash=FlightStore.digest(raw);
                FlightMessage message=null;
                String issue=null;
                try {
                    message=FlightMessage.parse(raw);
                    String prior=ids.putIfAbsent(message.messageId(),hash);
                    if(prior!=null && !prior.equals(hash)) issue="同一批内报文编号对应不同原文";
                } catch(IllegalArgumentException invalid) {
                    issue=invalid.getMessage();
                }
                entries.add(new Entry(name,raw,hash,message,issue));
            }
        } catch(IOException | IllegalArgumentException ex) {
            if(ex instanceof IllegalArgumentException invalid)throw invalid;
            throw new IllegalArgumentException("压缩包内容不完整或无法读取");
        }
        if(entries.isEmpty()) throw new IllegalArgumentException("压缩包中没有报文");
        if(entries.size()!=expected) throw new IllegalArgumentException("压缩包目录与报文数量不符");
        return List.copyOf(entries);
    }

    private static int directoryCount(byte[] bytes) {
        // Small replay batches do not need ZIP64 or multi-volume transport.
        var header=java.nio.ByteBuffer.wrap(bytes).order(java.nio.ByteOrder.LITTLE_ENDIAN);
        int lower=Math.max(0,bytes.length-22-65535);
        for (int pos=bytes.length-22;pos>=lower;pos--) {
            if(header.getInt(pos)!=0x06054b50) continue;
            int comment=Short.toUnsignedInt(header.getShort(pos+20));
            if((long)pos+22+comment!=bytes.length)continue;
            int entries=Short.toUnsignedInt(header.getShort(pos+10));
            long size=Integer.toUnsignedLong(header.getInt(pos+12));
            long offset=Integer.toUnsignedLong(header.getInt(pos+16));
            if(header.getShort(pos+4)!=0 || header.getShort(pos+6)!=0 ||
                Short.toUnsignedInt(header.getShort(pos+8))!=entries || entries>MAX_FILES ||
                offset+size!=pos || entries>0 && (size<46 || header.getInt((int)offset)!=0x02014b50)) {
                throw new IllegalArgumentException("压缩包目录不完整或超出单批限制");
            }
            return entries;
        }
        throw new IllegalArgumentException("压缩包缺少完整的结尾目录");
    }

    static Result process(byte[] archive,boolean submit,FlightStore store) {
        var entries=read(archive);
        boolean invalid=entries.stream().anyMatch(e->e.issue()!=null);
        var lines=new ArrayList<Line>();
        var totals=new LinkedHashMap<String,Integer>();
        boolean available=true;
        for(var entry:entries) {
            var message=entry.message();
            String disposition;
            String reason=entry.issue();
            boolean duplicate=false;
            Long revision=null;
            String event=null;
            if(reason!=null) {
                disposition="INVALID";
            } else if(invalid) {
                disposition="HELD";
                reason="须先修正同批异常报文";
            } else if(!submit) {
                disposition="PARSED";
            } else if(!available) {
                disposition="NOT_ATTEMPTED";
                reason="前一份未取得存储回执";
            } else {
                try {
                    var receipt=store.receive(message,entry.content());
                    disposition=receipt.disposition();
                    duplicate=receipt.duplicate();
                    revision=receipt.legRevision();
                    event=receipt.eventId();
                } catch(org.springframework.dao.DataAccessException transientFailure) {
                    available=false;
                    disposition="RECEIPT_UNKNOWN";
                    reason="请保持原文和编号重送，系统会核对已有回执";
                }
            }
            totals.merge(disposition,1,Integer::sum);
            lines.add(new Line(entry.file(),entry.sha256(),message==null?null:message.messageId(),
                message==null?null:message.flightId(),message==null?null:message.sourceVersion(),
                disposition,duplicate,revision,event,reason));
        }
        return new Result(FlightStore.digest(archive),submit&&!invalid,List.copyOf(lines),Map.copyOf(totals));
    }
}
