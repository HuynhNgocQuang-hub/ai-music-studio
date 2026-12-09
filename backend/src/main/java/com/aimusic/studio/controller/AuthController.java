package com.aimusic.studio.controller;

import com.aimusic.studio.cloud.AuthContextHolder;
import com.aimusic.studio.cloud.AuthInterceptor;
import com.aimusic.studio.cloud.CloudDatabaseService;
import com.aimusic.studio.cloud.JwtService;
import com.aimusic.studio.cloud.ObjectStorageService;
import com.aimusic.studio.cloud.QuotaRateLimitService;
import com.aimusic.studio.cloud.UserPrincipal;
import com.aimusic.studio.config.AppProperties;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;

@RestController
@RequestMapping("/api/auth")
public class AuthController {

    private static final Pattern EMAIL_PATTERN = Pattern.compile("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$");

    private final CloudDatabaseService db;
    private final JwtService jwtService;
    private final QuotaRateLimitService quotaService;
    private final ObjectStorageService objectStorage;

    @Autowired(required = false)
    private AppProperties appProperties;

    public AuthController(
            CloudDatabaseService db,
            JwtService jwtService,
            QuotaRateLimitService quotaService,
            ObjectStorageService objectStorage
    ) {
        this.db = db;
        this.jwtService = jwtService;
        this.quotaService = quotaService;
        this.objectStorage = objectStorage;
    }

    @PostMapping("/register")
    public Map<String, Object> register(@RequestBody Map<String, String> body) {
        String email = body != null && body.get("email") != null ? body.get("email").trim().toLowerCase(Locale.ROOT) : "";
        String password = body != null && body.get("password") != null ? body.get("password") : "";
        String displayName = body != null && body.get("display_name") != null ? body.get("display_name").trim() : "";

        if (email.length() > 255) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Email must not exceed 255 characters.");
        }
        if (!EMAIL_PATTERN.matcher(email).matches()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid email address.");
        }
        if (displayName.length() > 120) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Display name must not exceed 120 characters.");
        }
        if (password.length() < 6) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Password must be at least 6 characters.");
        }
        validatePasswordMaxLength(password);
        if (db.findUserByEmail(email).isPresent()) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Email is already registered.");
        }
        if (displayName.isBlank()) {
            displayName = email.substring(0, email.indexOf('@'));
            if (displayName.length() > 120) {
                displayName = displayName.substring(0, 120);
            }
        }

        String userId = "u_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        String passwordHash = jwtService.hashPassword(password);
        CloudDatabaseService.UserRecord created = db.createUser(userId, email, displayName, passwordHash, "user");
        UserPrincipal principal = new UserPrincipal(created.id(), created.email(), created.displayName(), created.role());
        String token = jwtService.issueToken(principal);
        return buildAuthPayload(true, token, principal);
    }

    @PostMapping("/login")
    public Map<String, Object> login(@RequestBody Map<String, String> body) {
        String email = body != null && body.get("email") != null ? body.get("email").trim().toLowerCase(Locale.ROOT) : "";
        String password = body != null && body.get("password") != null ? body.get("password") : "";
        if (email.isBlank() || password.isBlank()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Email and password are required.");
        }
        validatePasswordMaxLength(password);

        CloudDatabaseService.UserRecord user = db.findUserByEmail(email)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Invalid email or password."));
        if (!jwtService.verifyPassword(password, user.passwordHash())) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Invalid email or password.");
        }

        UserPrincipal principal = new UserPrincipal(user.id(), user.email(), user.displayName(), user.role());
        String token = jwtService.issueToken(principal);
        return buildAuthPayload(true, token, principal);
    }

    @PostMapping("/oauth/dev")
    public Map<String, Object> oauthDevLogin(
            @RequestBody(required = false) Map<String, String> body,
            HttpServletRequest request
    ) {
        if (db.isPostgresConnected() || !isLoopbackRequest(request)) {
            throw new ResponseStatusException(
                    HttpStatus.FORBIDDEN,
                    "Local sandbox OAuth login is only allowed from loopback when PostgreSQL is not active."
            );
        }
        String rawProvider = body != null && body.get("provider") != null
                ? body.get("provider").trim().toLowerCase(Locale.ROOT) : "google";
        final String provider = ("google".equals(rawProvider) || "github".equals(rawProvider)) ? rawProvider : "google";
        final String sandboxEmail = provider + ".creator@aimusic.local";
        if (body != null && body.get("email") != null && !body.get("email").isBlank()) {
            String requestedEmail = body.get("email").trim().toLowerCase(Locale.ROOT);
            if (!sandboxEmail.equals(requestedEmail)) {
                throw new ResponseStatusException(
                        HttpStatus.FORBIDDEN,
                        "Dev sandbox OAuth is restricted to " + sandboxEmail + "."
                );
            }
        }
        final String email = sandboxEmail;
        String rawDisplayName = (body != null && body.get("display_name") != null && !body.get("display_name").isBlank())
                ? body.get("display_name").trim()
                : (provider.equals("github") ? "GitHub Producer" : "Google Creator");
        final String displayName = rawDisplayName.length() > 120 ? rawDisplayName.substring(0, 120) : rawDisplayName;

        CloudDatabaseService.UserRecord user = db.findUserByEmail(email)
                .map(existing -> {
                    if (!isOauthRole(existing.role())) {
                        throw new ResponseStatusException(
                                HttpStatus.FORBIDDEN,
                                "An account with this email already exists. Please sign in with your password instead."
                        );
                    }
                    return existing;
                })
                .orElseGet(() -> {
                    String uid = "u_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
                    String pwHash = jwtService.hashPassword("oauth_" + UUID.randomUUID());
                    try {
                        return db.createUser(uid, email, displayName, pwHash, "oauth-" + provider);
                    } catch (DuplicateKeyException ex) {
                        CloudDatabaseService.UserRecord existing = db.findUserByEmail(email).orElseThrow(() -> ex);
                        if (!isOauthRole(existing.role())) {
                            throw new ResponseStatusException(
                                    HttpStatus.FORBIDDEN,
                                    "An account with this email already exists. Please sign in with your password instead."
                            );
                        }
                        return existing;
                    }
                });

        UserPrincipal principal = new UserPrincipal(user.id(), user.email(), user.displayName(), user.role());
        String token = jwtService.issueToken(principal);
        Map<String, Object> out = buildAuthPayload(true, token, principal);
        out.put("oauth_provider", provider + "-local-sandbox");
        return out;
    }

    private static boolean isLoopbackRequest(HttpServletRequest request) {
        if (request == null || !AuthInterceptor.isLoopbackAddress(request.getRemoteAddr())) {
            return false;
        }
        String forwarded = request.getHeader("X-Forwarded-For");
        if (forwarded != null && !forwarded.isBlank()) {
            String firstHop = forwarded.split(",")[0].trim();
            if (!AuthInterceptor.isLoopbackAddress(firstHop)) {
                return false;
            }
        }
        return true;
    }

    @GetMapping("/me")
    public Map<String, Object> currentSession() {
        UserPrincipal principal = AuthContextHolder.get();
        return buildAuthPayload(!principal.isGuest(), null, principal);
    }

    @PostMapping("/logout")
    public Map<String, Object> logout(HttpServletRequest request) {
        String token = AuthContextHolder.extractToken(request);
        boolean revoked = jwtService.revokeToken(token);
        AuthContextHolder.set(UserPrincipal.GUEST, request != null ? request.getRemoteAddr() : "127.0.0.1");
        Map<String, Object> out = buildAuthPayload(false, null, UserPrincipal.GUEST);
        out.put("status", "logged_out");
        out.put("revoked", revoked);
        return out;
    }

    @PostMapping("/change-password")
    public Map<String, Object> changePassword(@RequestBody(required = false) Map<String, String> body) {
        UserPrincipal principal = requireAuthenticatedPrincipal();
        String currentPassword = body != null && body.get("current_password") != null ? body.get("current_password") : "";
        String newPassword = body != null && body.get("new_password") != null ? body.get("new_password") : "";

        if (newPassword.length() < 6) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "New password must be at least 6 characters.");
        }
        validatePasswordMaxLength(newPassword);
        validatePasswordMaxLength(currentPassword);

        CloudDatabaseService.UserRecord user = db.findUserById(principal.userId())
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "User account not found."));
        boolean isOauthUser = isOauthRole(user.role());
        if (!isOauthUser && !jwtService.verifyPassword(currentPassword, user.passwordHash())) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Current password is incorrect.");
        }

        db.updateUserPassword(principal.userId(), jwtService.hashPassword(newPassword));
        return Map.of("ok", true, "status", "password_updated");
    }

    @GetMapping("/export-data")
    public Map<String, Object> exportData() {
        UserPrincipal principal = requireAuthenticatedPrincipal();
        String actorKey = "user:" + principal.userId();

        List<Map<String, Object>> projects = db.listProjectsByOwner(principal.userId()).stream()
                .map(p -> {
                    Map<String, Object> item = new LinkedHashMap<>();
                    item.put("project_id", p.projectId());
                    item.put("title", p.title());
                    item.put("genre", p.genre());
                    item.put("visibility", p.visibility());
                    item.put("share_slug", p.shareSlug());
                    item.put("published_at", p.publishedAt());
                    item.put("storage_key", p.storageKey());
                    item.put("updated_at", p.updatedAt());
                    return item;
                })
                .toList();

        List<Map<String, Object>> releases = db.listReleases("", "", "recent", principal.userId(), null).stream()
                .map(r -> {
                    Map<String, Object> item = new LinkedHashMap<>();
                    item.put("share_slug", r.shareSlug());
                    item.put("project_id", r.projectId());
                    item.put("title", r.title());
                    item.put("artist", r.artist());
                    item.put("genre", r.genre());
                    item.put("bpm", r.bpm());
                    item.put("detected_key", r.detectedKey());
                    item.put("scale", r.scale());
                    item.put("total_bars", r.totalBars());
                    item.put("master_format", r.masterFormat());
                    item.put("lufs_target", r.lufsTarget());
                    item.put("plays_count", r.playsCount());
                    item.put("created_at", r.createdAt());
                    return item;
                })
                .toList();

        List<String> followingIds = db.listFollowingIds(actorKey).stream().sorted().toList();

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("exported_at", Instant.now().toString());
        out.put("user", buildUserMap(principal, true));
        out.put("quota", quotaService.getSummary(principal, actorKey));
        out.put("projects", projects);
        out.put("releases", releases);
        out.put("following_ids", followingIds);
        return out;
    }

    private static void validatePasswordMaxLength(String password) {
        if (password != null && password.length() > 256) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Password must not exceed 256 characters.");
        }
    }

    private static boolean isOauthRole(String role) {
        return role != null && role.toLowerCase(Locale.ROOT).startsWith("oauth");
    }

    private UserPrincipal requireAuthenticatedPrincipal() {
        UserPrincipal principal = AuthContextHolder.get();
        if (principal == null || principal.isGuest()) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Authentication required.");
        }
        return principal;
    }

    private Map<String, Object> buildAuthPayload(boolean authenticated, String token, UserPrincipal principal) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("authenticated", authenticated);
        if (token != null) {
            out.put("token", token);
        }
        out.put("user", buildUserMap(principal, false));
        String actorKey = principal.isGuest() ? AuthContextHolder.getActorQuotaKey() : ("user:" + principal.userId());
        out.put("quota", quotaService.getSummary(principal, actorKey));

        Map<String, Object> cloud = new LinkedHashMap<>();
        cloud.putAll(db.status());
        cloud.putAll(objectStorage.status());
        cloud.put("auth_mode", "hybrid_jwt");
        cloud.put("oauth_providers_configured", Map.of(
                "google", appProperties != null && appProperties.isGoogleOauthConfigured(),
                "github", appProperties != null && appProperties.isGithubOauthConfigured()
        ));
        out.put("cloud", cloud);
        return out;
    }

    private Map<String, Object> buildUserMap(UserPrincipal principal, boolean includeCreatedAt) {
        Map<String, Object> userMap = new LinkedHashMap<>();
        userMap.put("user_id", principal.userId());
        userMap.put("email", principal.email());
        String resolvedName = principal.displayName();
        String createdAt = null;
        if (!principal.isGuest()) {
            var profOpt = db.getUserProfile(principal.userId());
            if (profOpt.isPresent()) {
                var prof = profOpt.get();
                if (prof.displayName() != null && !prof.displayName().isBlank()) {
                    resolvedName = prof.displayName();
                }
                if (prof.bio() != null && !prof.bio().isBlank()) {
                    userMap.put("bio", prof.bio());
                }
                createdAt = prof.createdAt();
            }
        }
        userMap.put("display_name", resolvedName);
        userMap.put("role", principal.role());
        if (includeCreatedAt && createdAt != null) {
            userMap.put("created_at", createdAt);
        }
        return userMap;
    }
}
