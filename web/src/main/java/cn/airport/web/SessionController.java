package cn.airport.web;

import jakarta.servlet.http.HttpServletRequest;
import java.util.Map;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.http.*;

@RestController
class SessionController {
    @GetMapping("/health") Map<String,String> health(){return Map.of("service","web","status","UP");}
    @GetMapping("/api/v1/me") Access.User me(HttpServletRequest r){return Access.user(r);}
    @PostMapping("/api/v1/session") Access.User login(HttpServletRequest r){
        var old=r.getSession(false);if(old!=null)old.invalidate();
        var u=Access.user(r);r.getSession(true).setAttribute("dispatch.user",u);return u;
    }
    @DeleteMapping("/api/v1/session") Map<String,Boolean> logout(HttpServletRequest r){
        var s=r.getSession(false);if(s!=null)s.invalidate();return Map.of("signedOut",true);
    }
}
@RestControllerAdvice
class ApiErrors {
    @ExceptionHandler(ResponseStatusException.class)
    ResponseEntity<Map<String,String>> present(ResponseStatusException ex){
        return ResponseEntity.status(ex.getStatusCode()).body(Map.of("message",ex.getReason()==null?"请求未获准":ex.getReason()));
    }
    @ExceptionHandler(org.springframework.dao.DataAccessException.class)
    ResponseEntity<Map<String,String>> unavailable(org.springframework.dao.DataAccessException e){
        org.slf4j.LoggerFactory.getLogger(ApiErrors.class).warn("Database request failed",e);
        return ResponseEntity.status(503).body(Map.of("message","数据查询暂不可用，请稍后刷新"));
    }
}
