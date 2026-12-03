package cn.airport.web;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;
import org.springframework.web.server.ResponseStatusException;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Base64;
import java.util.HashMap;
import java.util.Map;

@Component
class Access extends OncePerRequestFilter {
    record User(String name, String airport, String shift, String role, boolean canDispatch) implements java.io.Serializable {}
    private record Account(User user, byte[] passwordHash) {}
    private final Map<String,Account> accounts = new HashMap<>();

    Access(@Value("${dispatch.airport}") String airport, @Value("${dispatch.user}") String user,
           @Value("${dispatch.password}") String password, @Value("${dispatch.relief-user}") String relief,
           @Value("${dispatch.relief-password}") String reliefPassword, @Value("${dispatch.viewer-user}") String viewer,
           @Value("${dispatch.viewer-password}") String viewerPassword, @Value("${dispatch.shift}") String shift,
           @Value("${dispatch.role}") String role, @Value("${dispatch.viewer-shift}") String viewerShift,
           @Value("${dispatch.viewer-role}") String viewerRole) {
        if(password.isBlank()) throw new IllegalArgumentException("Configure WEB_PASSWORD");
        add(new User(user, airport, shift, role, true), password);
        if(!reliefPassword.isEmpty()) add(new User(relief, airport, shift, role, true), reliefPassword);
        if(!viewerPassword.isEmpty()) add(new User(viewer, airport, viewerShift, viewerRole, false), viewerPassword);
    }
    private void add(User user, String password) {
        if(!user.name().matches("[A-Za-z0-9_.-]{1,64}") || accounts.containsKey(user.name()))
            throw new IllegalArgumentException("Invalid or repeated operator account");
        accounts.put(user.name(), new Account(user, hash(password)));
    }
    private static byte[] hash(String value) {
        try { return MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8)); }
        catch(java.security.NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
    }
    private User authenticate(String header) {
        if(header==null || !header.startsWith("Basic ") || header.length()>4096) return null;
        try {
            String pair=new String(Base64.getDecoder().decode(header.substring(6)),StandardCharsets.UTF_8);
            int sep=pair.indexOf(':');
            if(sep<1) return null;
            Account a=accounts.get(pair.substring(0,sep));
            byte[] candidate=hash(pair.substring(sep+1));
            return a!=null && MessageDigest.isEqual(a.passwordHash(),candidate)?a.user():null;
        } catch(IllegalArgumentException ex){return null;}
    }
    static User user(HttpServletRequest req){return (User)req.getAttribute("dispatch.user");}
    static void forbid(){throw new ResponseStatusException(HttpStatus.FORBIDDEN,"当前账号无此操作权限");}
    private void deny(HttpServletResponse res,int status,String message) throws IOException {
        res.setStatus(status);res.setContentType("application/json;charset=UTF-8");
        res.getWriter().write("{\"message\":\""+message+"\"}");
    }
    @Override protected void doFilterInternal(HttpServletRequest req, HttpServletResponse res, FilterChain chain)
            throws IOException,ServletException {
        res.setHeader("X-Content-Type-Options","nosniff");
        res.setHeader("Referrer-Policy","same-origin");
        res.setHeader("Content-Security-Policy","default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
        if(!req.getRequestURI().startsWith("/api/")){chain.doFilter(req,res);return;}
        res.setHeader("Cache-Control","no-store");
        var session=req.getSession(false);
        User user=req.getHeader("Authorization")!=null?authenticate(req.getHeader("Authorization")):
            session==null?null:(User)session.getAttribute("dispatch.user");
        if(user==null){deny(res,401,"请输入有效值班账号和口令");return;}
        if(!req.getMethod().equals("GET") && !req.getMethod().equals("HEAD")) {
            if(!"dispatch-web".equals(req.getHeader("X-Requested-With"))){
                deny(res,403,"缺少同源操作标记");return;
            }
            if(!req.getRequestURI().equals("/api/v1/session") && !user.canDispatch()){
                deny(res,403,"此席位为只读席位");return;
            }
        }
        req.setAttribute("dispatch.user",user);
        chain.doFilter(req,res);
    }
}
