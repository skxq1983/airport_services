package cn.airport.web;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

@Component
class CursorCodec {
    private final byte[] key;
    CursorCodec(@Value("${dispatch.engine-token}") String key){this.key=key.getBytes(StandardCharsets.UTF_8);}
    private String sign(String domain,String data) {
        try {
            var mac=Mac.getInstance("HmacSHA256");mac.init(new SecretKeySpec(key,"HmacSHA256"));
            return Base64.getUrlEncoder().withoutPadding().encodeToString(mac.doFinal((domain+"\n"+data).getBytes(StandardCharsets.UTF_8)));
        } catch(java.security.GeneralSecurityException ex){throw new IllegalStateException(ex);}
    }
    record Position(int offset,long atMillis) {}
    String encode(int offset,long atMillis,String scope,String version) {
        String value=offset+"."+atMillis+"."+version;
        return value+"."+sign(scope,value);
    }
    Position decode(String token,String scope,String version) {
        if(token==null || token.isBlank())return new Position(0,System.currentTimeMillis());
        try {
            if(token.length()>250)throw new IllegalArgumentException();
            String[] p=token.split("\\.",-1);
            if(p.length!=4 || !MessageDigest.isEqual(sign(scope,String.join(".",p[0],p[1],p[2])).getBytes(StandardCharsets.US_ASCII),
                p[3].getBytes(StandardCharsets.US_ASCII)) || System.currentTimeMillis()-Long.parseLong(p[1])>900000 ||
                !p[2].equals(version))throw new IllegalArgumentException();
            int offset=Integer.parseInt(p[0]);if(offset<0)throw new IllegalArgumentException();
            return new Position(offset,Long.parseLong(p[1]));
        }catch(IllegalArgumentException ex){throw new ResponseStatusException(HttpStatus.CONFLICT,"班次数据或筛选已变化，请从第一页重新查询");}
    }
}
