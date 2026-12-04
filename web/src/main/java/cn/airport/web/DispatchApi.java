package cn.airport.web;

import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.net.URI;
import java.net.http.*;
import java.time.Duration;
import java.util.*;

@RestController
@RequestMapping("/api/v1")
class DispatchApi {
    private final ReadModel read;
    private final URI engine;
    private final String token;
    private final ObjectMapper json;
    private final HttpClient client=HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(4)).build();
    DispatchApi(ReadModel read,@Value("${dispatch.engine-url}") String engine,@Value("${dispatch.engine-token}") String token,
            ObjectMapper json){
        this.read=read;this.engine=URI.create(engine);this.token=token;this.json=json;
        if(token.isBlank() || !Set.of("http","https").contains(this.engine.getScheme()) || this.engine.getHost()==null)
            throw new IllegalArgumentException("Configure ENGINE_URL and ENGINE_TOKEN");
    }
    @GetMapping("/flights") Object flights(HttpServletRequest r,@RequestParam Map<String,String> f){return read.flights(Access.user(r),f);}
    @GetMapping("/intake-review") Object intakeReview(HttpServletRequest r,@RequestParam Map<String,String> f){return read.intakeReview(Access.user(r),f);}
    @GetMapping("/tasks") Object tasks(HttpServletRequest r,@RequestParam Map<String,String> f){return read.tasks(Access.user(r),f);}
    @GetMapping("/tasks/{id}") Object detail(HttpServletRequest r,@PathVariable String id){return read.detail(Access.user(r),id);}
    @GetMapping("/handover/register")
    Object register(HttpServletRequest request,@RequestParam String shiftId) {
        var user=Access.user(request);
        requireWholeShift(user,shiftId);
        return relay(user,"handover/register?shiftId="+encode(shiftId),null,null);
    }
    @GetMapping("/ledger/snapshots")
    Object snapshots(HttpServletRequest request,@RequestParam String shiftId) {
        var user=Access.user(request);
        requireWholeShift(user,shiftId);
        return read.snapshots(user,shiftId);
    }

    @GetMapping("/ledger/compare")
    Object compare(HttpServletRequest request,@RequestParam String shiftId,
                   @RequestParam String from,@RequestParam(required=false) String to) {
        var user=Access.user(request);
        requireWholeShift(user,shiftId);
        String route="ledger/compare?shiftId="+encode(shiftId)+"&from="+encode(from);
        if(to!=null)route+="&to="+encode(to);
        return relay(user,route,null,null);
    }

    @GetMapping("/shift-preview")
    Object shiftPreview(HttpServletRequest request,@RequestParam String shiftId) {
        var user=Access.user(request);
        requireWholeShift(user,shiftId);
        return relay(user,"shift-preview?shiftId="+encode(shiftId),null,null);
    }

    @GetMapping("/reference/receipts/{key}")
    Object referenceReceipt(HttpServletRequest request,@PathVariable String key) {
        var user=Access.user(request);
        requireWholeShift(user,"");
        if(!key.matches("[A-Za-z0-9_.:-]{1,100}"))throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"操作编号无效");
        return relay(user,"reference/receipts/"+encode(key),null,null);
    }

    @GetMapping("/reference/catalog")
    Object referenceCatalog(HttpServletRequest request) {
        var user=Access.user(request);
        requireWholeShift(user,"");
        return relay(user,"reference/catalog",null,null);
    }

    @PostMapping({"/reference/preview","/reference/commit"})
    Object referenceWrite(HttpServletRequest request,@RequestBody Map<String,Object> body,
                          @RequestHeader("Idempotency-Key") String key) {
        var user=Access.user(request);
        requireWholeShift(user,"");
        boolean commit=request.getServletPath().endsWith("/commit");
        var fields=commit?Set.of("type","csv","preview"):Set.of("type","csv");
        var allowed=new java.util.HashSet<>(fields);
        allowed.add("mode");allowed.add("reason");
        if (!body.keySet().containsAll(fields) || !allowed.containsAll(body.keySet()) || !(body.get("csv") instanceof String csv) || csv.length()>350000) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"资料登记请求超出单批范围或字段不完整");
        }
        return relay(user,commit?"reference/commit":"reference/preview",body,key);
    }

    @GetMapping("/history") Object history(HttpServletRequest r,@RequestParam Map<String,String> f){return read.history(Access.user(r),f);}
    @GetMapping("/ledger") Object ledger(HttpServletRequest r,@RequestParam String shiftId,@RequestParam(required=false) String snapshotId){
        var u=Access.user(r);
        if(snapshotId==null||snapshotId.isBlank())return read.ledger(u,shiftId);
        requireWholeShift(u,shiftId);
        return relay(u,"ledger?shiftId="+encode(shiftId)+"&snapshotId="+encode(snapshotId),null,null);
    }
    private static String encode(String s){return java.net.URLEncoder.encode(s,java.nio.charset.StandardCharsets.UTF_8);}
    private void requireWholeShift(Access.User u,String shift){
        if(!u.canDispatch() || !u.role().isEmpty() || (!u.shift().isEmpty()&&!u.shift().equals(shift)))Access.forbid();
    }

    private ResponseEntity<byte[]> relay(Access.User u,String path,Map<String,Object> body,String key){
        var request=HttpRequest.newBuilder(engine.resolve("/internal/v1/"+path)).timeout(Duration.ofSeconds(path.startsWith("reference/") || path.startsWith("shift-preview")?45:15))
            .header("Accept","application/json").header("Authorization","Bearer "+token)
            .header("X-Operator",u.name()).header("X-Airport",u.airport());
        if(body!=null){
            if(key==null || !key.matches("[A-Za-z0-9_:.\\-]{1,100}"))
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"请提供有效的操作幂等键");
            request.header("Content-Type","application/json").header("Idempotency-Key",key)
                .POST(HttpRequest.BodyPublishers.ofByteArray(json.writeValueAsBytes(body)));
        } else request.GET();
        try {
            var res=client.send(request.build(),HttpResponse.BodyHandlers.ofByteArray());
            return ResponseEntity.status(res.statusCode()).contentType(MediaType.APPLICATION_JSON).body(res.body());
        }catch(InterruptedException ex){
            Thread.currentThread().interrupt();throw unavailable();
        }catch(IOException ex){throw unavailable();}
    }
    private static ResponseStatusException unavailable(){
        return new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,"引擎回执暂不可用。请保留原操作重试，以核实办理结果");
    }
    @GetMapping("/tasks/{id}/evidence")
    Object evidence(HttpServletRequest request,@PathVariable String id,@RequestParam String slotId,
                    @RequestParam String person,@RequestParam(required=false) String compare) {
        var user=Access.user(request);
        requireWholeShift(user,"");
        read.requireSlot(user,slotId,id);
        String segment=org.springframework.web.util.UriUtils.encodePathSegment(slotId,java.nio.charset.StandardCharsets.UTF_8);
        String path="slots/"+segment+"/evidence?person="+encode(person);
        if(compare!=null)path+="&compare="+encode(compare);
        return relay(user,path,null,null);
    }

    @GetMapping("/tasks/{id}/candidates")
    ResponseEntity<byte[]> candidates(HttpServletRequest r,@PathVariable String id,@RequestParam String slotId){
        var u=Access.user(r);read.requireSlot(u,slotId,id);
        String encoded=org.springframework.web.util.UriUtils.encodePathSegment(slotId,java.nio.charset.StandardCharsets.UTF_8);
        return relay(u,"slots/"+encoded+"/candidates",null,null);
    }
    private static String field(Map<String,Object> b,String key){
        if(!(b.get(key) instanceof String s) || s.isBlank() || s.length()>160)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"需提供有效字段 "+key);
        return s;
    }
    private static final Map<String,Set<String>> FIELDS=Map.of(
        "assignments/confirm",Set.of("slotId","taskId","personId","expectedSlotVersion","expectedTaskVersion","reason"),
        "gaps/followup",Set.of("slotId","owner","dueAt","reason"),
        "handover/offer",Set.of("slotId","toOperator","reason"),
        "handover/accept",Set.of("slotId","reason"),
        "handover/batch",Set.of("shiftId","action","toOperator","reason","expectedVersion","slots"),
        "ledger/close",Set.of("shiftId","reason"),
        "availability",Set.of("personId","available","startAt","endAt","reason"));
    @PostMapping({"/assignments/confirm","/gaps/followup","/handover/offer","/handover/accept","/handover/batch","/availability","/ledger/close"})
    ResponseEntity<byte[]> command(HttpServletRequest r,@RequestBody Map<String,Object> b,
                                   @RequestHeader(name="Idempotency-Key",required=false) String key) {
        var u=Access.user(r);if(!u.canDispatch())Access.forbid();
        String path=r.getServletPath().substring("/api/v1/".length());
        Set<String> allowed=FIELDS.get(path);
        if(allowed==null || !allowed.containsAll(b.keySet()))throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"命令字段与接口约定不一致");
        if(path.equals("ledger/close")||path.equals("handover/batch")){
            requireWholeShift(u,field(b,"shiftId"));
        }else if(path.equals("availability")){
            if(!u.shift().isEmpty() || !u.role().isEmpty())Access.forbid();
        }else{
            String taskId=path.equals("assignments/confirm")?field(b,"taskId"):null;
            read.requireSlot(u,field(b,"slotId"),taskId);
        }
        return relay(u,path,b,key);
    }
}
