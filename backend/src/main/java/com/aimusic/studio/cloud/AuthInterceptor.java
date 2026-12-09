package com.aimusic.studio.cloud;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.HandlerInterceptor;

import java.io.IOException;
import java.util.Optional;

/**
 * Resolves Bearer JWT into AuthContextHolder (or Guest identity in Hybrid SaaS mode) per request.
 * Explicitly presented invalid, expired, or logged-out Bearer tokens return HTTP 401.
 */
@Component
public class AuthInterceptor implements HandlerInterceptor {

    private final JwtService jwtService;

    public AuthInterceptor(JwtService jwtService) {
        this.jwtService = jwtService;
    }

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) throws IOException {
        String path = request.getRequestURI();
        String token = AuthContextHolder.extractToken(request);
        UserPrincipal principal = UserPrincipal.GUEST;

        if (token != null) {
            Optional<UserPrincipal> verified = jwtService.verifyToken(token);
            if (verified.isEmpty()) {
                // Allow idempotent logout even if client token already expired/revoked
                if (path != null && path.endsWith("/api/auth/logout")) {
                    AuthContextHolder.set(UserPrincipal.GUEST, extractIp(request));
                    return true;
                }
                response.setStatus(HttpServletResponse.SC_UNAUTHORIZED);
                response.setContentType(MediaType.APPLICATION_JSON_VALUE);
                response.getWriter().write("{\"detail\":\"Session token is invalid, expired, or has been logged out.\"}");
                return false;
            }
            principal = verified.get();
        }

        AuthContextHolder.set(principal, extractIp(request));
        return true;
    }

    private static String extractIp(HttpServletRequest request) {
        String remoteAddr = request.getRemoteAddr();
        if (isTrustedProxy(remoteAddr)) {
            String forwarded = request.getHeader("X-Forwarded-For");
            if (forwarded != null && !forwarded.isBlank()) {
                String firstHop = forwarded.split(",")[0].trim();
                if (!firstHop.isBlank()) {
                    return firstHop;
                }
            }
        }
        return (remoteAddr != null && !remoteAddr.isBlank()) ? remoteAddr : "127.0.0.1";
    }

    public static boolean isLoopbackAddress(String ip) {
        if (ip == null || ip.isBlank()) {
            return false;
        }
        String addr = ip.trim();
        return "127.0.0.1".equals(addr) || "::1".equals(addr) || "0:0:0:0:0:0:0:1".equals(addr);
    }

    public static boolean isTrustedProxy(String ip) {
        if (ip == null || ip.isBlank()) {
            return false;
        }
        String addr = ip.trim();
        if (isLoopbackAddress(addr)) {
            return true;
        }
        String[] parts = addr.split("\\.");
        if (parts.length == 4) {
            try {
                int p0 = Integer.parseInt(parts[0]);
                int p1 = Integer.parseInt(parts[1]);
                int p2 = Integer.parseInt(parts[2]);
                int p3 = Integer.parseInt(parts[3]);
                if (p0 < 0 || p0 > 255 || p1 < 0 || p1 > 255 || p2 < 0 || p2 > 255 || p3 < 0 || p3 > 255) {
                    return false;
                }
                return p0 == 10
                        || p0 == 127
                        || (p0 == 172 && p1 >= 16 && p1 <= 31)
                        || (p0 == 192 && p1 == 168);
            } catch (NumberFormatException ignored) {
                return false;
            }
        }
        return false;
    }

    @Override
    public void afterCompletion(HttpServletRequest request, HttpServletResponse response, Object handler, Exception ex) {
        AuthContextHolder.clear();
    }
}
