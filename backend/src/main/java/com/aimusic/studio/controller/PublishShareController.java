package com.aimusic.studio.controller;

import com.aimusic.studio.audio.JavaAudioFallbackService;
import com.aimusic.studio.audio.MasterAudioExportService;
import com.aimusic.studio.cloud.AuthContextHolder;
import com.aimusic.studio.cloud.CloudDatabaseService;
import com.aimusic.studio.cloud.CloudProjectAccessService;
import com.aimusic.studio.cloud.ObjectStorageService;
import com.aimusic.studio.cloud.QuotaRateLimitService;
import com.aimusic.studio.cloud.ReleaseDtoMapper;
import com.aimusic.studio.cloud.UserPrincipal;
import com.aimusic.studio.model.LyricLine;
import com.aimusic.studio.model.ProjectState;
import com.aimusic.studio.model.TrackState;
import com.aimusic.studio.store.ProjectStateStore;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

@RestController
public class PublishShareController {

    private final ProjectStateStore store;
    private final JavaAudioFallbackService audioFallback;
    private final MasterAudioExportService masterAudioExportService;
    private final CloudDatabaseService cloudDb;
    private final ObjectStorageService objectStorage;
    private final QuotaRateLimitService quotaService;
    private final CloudProjectAccessService projectAccess;
    private final ReleaseDtoMapper releaseDtoMapper;

    public PublishShareController(
            ProjectStateStore store,
            JavaAudioFallbackService audioFallback,
            MasterAudioExportService masterAudioExportService,
            CloudDatabaseService cloudDb,
            ObjectStorageService objectStorage,
            QuotaRateLimitService quotaService,
            CloudProjectAccessService projectAccess,
            ReleaseDtoMapper releaseDtoMapper
    ) {
        this.store = store;
        this.audioFallback = audioFallback;
        this.masterAudioExportService = masterAudioExportService;
        this.cloudDb = cloudDb;
        this.objectStorage = objectStorage;
        this.quotaService = quotaService;
        this.projectAccess = projectAccess;
        this.releaseDtoMapper = releaseDtoMapper;
    }

    @PostMapping("/api/projects/{projectId}/publish")
    public Map<String, Object> publishProject(
            @PathVariable("projectId") String projectId,
            @RequestBody(required = false) Map<String, Object> body
    ) {
        ProjectState project = loadOrRehydrateProject(projectId)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND,
                        "Project '" + projectId + "' not found."));

        UserPrincipal principal = AuthContextHolder.get();
        String callerOwner = AuthContextHolder.getOwnerId();
        String projectOwner = project.getOwnerId();
        if (projectOwner != null && projectOwner.startsWith("u_") && !projectOwner.equals(callerOwner)) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN,
                    "You do not have permission to publish another user's project.");
        }
        if ((projectOwner == null || "guest".equals(projectOwner)) && !principal.isGuest()) {
            project.setOwnerId(callerOwner);
        } else if (projectOwner == null || projectOwner.isBlank()) {
            project.setOwnerId("guest");
        }

        Map<String, TrackState> tracks = project.getTracks();
        if (tracks != null && !tracks.isEmpty() && tracks.values().stream().allMatch(t -> t == null || t.isMute())) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,
                    "All tracks are muted; unmute at least one track before publishing.");
        }

        String requestedFormat = body != null && body.get("format") instanceof String s
                ? s.trim().toLowerCase(Locale.ROOT) : "mp3";
        String format = switch (requestedFormat) {
            case "flac", "wav", "mp3" -> requestedFormat;
            default -> "mp3";
        };
        String bitrate = body != null && body.get("bitrate") instanceof String b && b.trim().startsWith("192")
                ? "192k" : "320k";
        String title = body != null && body.get("title") instanceof String t && !t.isBlank()
                ? t.trim() : (project.getTitle() != null ? project.getTitle() : projectId);
        String defaultArtist = principal.isGuest() ? "AI Music Studio Creator" : principal.displayName();
        String artist = body != null && body.get("artist") instanceof String a && !a.isBlank()
                ? a.trim() : defaultArtist;
        String genre = body != null && body.get("genre") instanceof String g && !g.isBlank()
                ? g.trim() : (project.getConfig() != null ? project.getConfig().getGenre() : "Pop");
        if (title.length() > 255) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Release title must not exceed 255 characters.");
        }
        if (artist.length() > 160) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Artist name must not exceed 160 characters.");
        }
        if (genre.length() > 64) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Genre must not exceed 64 characters.");
        }
        boolean applyMastering = !(body != null && Boolean.FALSE.equals(body.get("apply_mastering")));
        if (body != null && body.get("target_lufs") instanceof Number tl) {
            double targetLufsVal = tl.doubleValue();
            if (Double.isFinite(targetLufsVal)) {
                double clampedLufs = Math.max(-20.0, Math.min(-8.0, targetLufsVal));
                if (project.getMastering() == null) {
                    project.setMastering(new com.aimusic.studio.model.MasteringSettings());
                }
                project.getMastering().setTargetLufs(clampedLufs);
            }
        }

        MasterAudioExportService.ExportResult exported = masterAudioExportService.renderMasterAudio(
                project,
                new MasterAudioExportService.ExportRequestParams(
                        format, "ai_mix", applyMastering, bitrate,
                        title, artist, "AI Music Studio", genre, true
                )
        );
        byte[] masterBytes = exported.audioBytes();
        String resolvedFormat = exported.resolvedFormat();

        byte[] aimusicBytes = audioFallback.exportAimusicBundle(project, store);
        quotaService.consumeExportQuota(principal, AuthContextHolder.getActorQuotaKey(), masterBytes.length + aimusicBytes.length);

        String shareSlug = (project.getShareSlug() != null && !project.getShareSlug().isBlank())
                ? project.getShareSlug().toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9-]", "-").replaceAll("-+", "-").replaceAll("^-|-$", "")
                : buildSlug(title, projectId);
        if (shareSlug.isBlank()) {
            shareSlug = buildSlug(title, projectId);
        }
        Optional<CloudDatabaseService.PublishedReleaseRecord> existingSlug = cloudDb.findReleaseBySlug(shareSlug);
        if (existingSlug.isPresent()) {
            CloudDatabaseService.PublishedReleaseRecord prevRel = existingSlug.get();
            boolean sameProject = prevRel.projectId().equals(projectId);
            boolean sameOwner = prevRel.ownerId() == null || "guest".equals(prevRel.ownerId())
                    || prevRel.ownerId().equals(project.getOwnerId());
            if (!sameProject || !sameOwner) {
                throw new ResponseStatusException(HttpStatus.CONFLICT,
                        "Share slug '" + shareSlug + "' is already in use by another project.");
            }
        }
        String now = Instant.now().toString();

        String masterKey = "masters/" + shareSlug + "." + resolvedFormat;
        String bundleKey = "projects/" + project.getOwnerId() + "/" + projectId + ".aimusic";
        objectStorage.putObject(masterKey, masterBytes, contentTypeForFormat(resolvedFormat));
        objectStorage.putObject(bundleKey, aimusicBytes, "application/zip");

        project.setVisibility("public");
        project.setShareSlug(shareSlug);
        project.setPublishedAt(now);
        project.setSource("saved");
        store.saveProject(project);

        persistProjectRecord(project, bundleKey);

        double lufs = project.getMastering() != null ? project.getMastering().getTargetLufs() : -14.0;
        String lyricsSummary = buildLyricsSummary(project);
        CloudDatabaseService.PublishedReleaseRecord release = new CloudDatabaseService.PublishedReleaseRecord(
                shareSlug,
                projectId,
                project.getOwnerId(),
                title,
                artist,
                genre,
                project.getAnalysis() != null ? project.getAnalysis().getBpm() : 120.0,
                project.getAnalysis() != null ? project.getAnalysis().getDetectedKey() : "C",
                project.getAnalysis() != null ? project.getAnalysis().getDetectedScale() : "major",
                project.getSongStructure() != null ? project.getSongStructure().getTotalBars() : 4,
                resolvedFormat,
                lufs,
                masterKey,
                lyricsSummary,
                0,
                now
        );
        cloudDb.upsertRelease(release);

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("status", "published");
        out.put("project_id", projectId);
        out.put("share_slug", shareSlug);
        out.put("share_url", "/share/" + shareSlug);
        out.put("stream_url", "/api/share/" + shareSlug + "/audio");
        out.put("format", resolvedFormat);
        out.put("title", title);
        out.put("artist", artist);
        out.put("genre", genre);
        out.put("lufs_target", lufs);
        out.put("published_at", now);
        out.put("object_storage_backend", objectStorage.getBackendName());
        out.put("project_state", project);
        return out;
    }

    @DeleteMapping("/api/projects/{projectId}/publish")
    public Map<String, Object> unpublishProject(@PathVariable("projectId") String projectId) {
        ProjectState project = loadOrRehydrateProject(projectId)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND,
                        "Project '" + projectId + "' not found."));
        String callerOwner = AuthContextHolder.getOwnerId();
        String projectOwner = project.getOwnerId();
        if (projectOwner != null && projectOwner.startsWith("u_") && !projectOwner.equals(callerOwner)) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN,
                    "You do not have permission to unpublish another user's project.");
        }

        cloudDb.findReleaseByProjectId(projectId).ifPresent(rel -> objectStorage.deleteObject(rel.masterStorageKey()));
        cloudDb.deleteReleaseByProjectId(projectId);

        project.setVisibility("private");
        project.setShareSlug(null);
        project.setPublishedAt(null);
        store.saveProject(project);
        persistProjectRecord(project, null);
        return Map.of("status", "unpublished", "project_id", projectId);
    }

    @GetMapping("/api/share")
    public Map<String, Object> listPublicReleases(
            @RequestParam(value = "page", defaultValue = "1") int page,
            @RequestParam(value = "limit", defaultValue = "12") int limit,
            @RequestParam(value = "search", defaultValue = "") String search,
            @RequestParam(value = "genre", defaultValue = "") String genre,
            @RequestParam(value = "sort", defaultValue = "recent") String sort,
            @RequestParam(value = "scope", defaultValue = "all") String scope,
            @RequestParam(value = "creator", defaultValue = "") String creator
    ) {
        String actorKey = AuthContextHolder.getActorQuotaKey();
        Set<String> followingIds = "following".equalsIgnoreCase(scope)
                ? cloudDb.listFollowingIds(actorKey)
                : null;
        List<CloudDatabaseService.PublishedReleaseRecord> all = cloudDb.listReleases(search, genre, sort, creator, followingIds);
        int total = all.size();
        int safeLimit = Math.max(1, Math.min(limit, 50));
        int totalPages = total > 0 ? Math.max(1, (int) Math.ceil((double) total / safeLimit)) : 1;
        int safePage = Math.max(1, Math.min(page, totalPages));
        int start = (safePage - 1) * safeLimit;
        int end = Math.min(total, start + safeLimit);
        List<Map<String, Object>> items = new ArrayList<>();
        for (int i = start; i < end; i++) {
            items.add(releaseDtoMapper.toShareReleaseMap(all.get(i), null, actorKey));
        }
        return Map.of(
                "items", items,
                "total", total,
                "page", safePage,
                "limit", safeLimit,
                "total_pages", totalPages
        );
    }

    @GetMapping("/api/share/{slug}")
    public Map<String, Object> getPublicRelease(@PathVariable("slug") String slug) {
        CloudDatabaseService.PublishedReleaseRecord rel = cloudDb.findReleaseBySlug(slug)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND,
                        "Published demo '" + slug + "' not found."));
        cloudDb.incrementReleasePlays(slug);
        CloudDatabaseService.PublishedReleaseRecord refreshed = cloudDb.findReleaseBySlug(slug).orElse(rel);
        ProjectState state = loadOrRehydrateProject(rel.projectId()).orElse(null);
        return releaseDtoMapper.toShareReleaseMap(refreshed, state, AuthContextHolder.getActorQuotaKey());
    }

    @PostMapping("/api/share/{slug}/like")
    public Map<String, Object> toggleShareLike(@PathVariable("slug") String slug) {
        cloudDb.findReleaseBySlug(slug)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND,
                        "Published demo '" + slug + "' not found."));
        return cloudDb.toggleReleaseLike(slug, AuthContextHolder.getActorQuotaKey());
    }

    @GetMapping("/api/share/{slug}/comments")
    public Map<String, Object> listShareComments(@PathVariable("slug") String slug) {
        cloudDb.findReleaseBySlug(slug)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND,
                        "Published demo '" + slug + "' not found."));
        List<Map<String, Object>> items = cloudDb.listReleaseComments(slug).stream()
                .map(ReleaseDtoMapper::toCommentMap)
                .toList();
        return Map.of("share_slug", slug, "items", items, "count", items.size());
    }

    @PostMapping("/api/share/{slug}/comments")
    public Map<String, Object> addShareComment(
            @PathVariable("slug") String slug,
            @RequestBody Map<String, Object> body
    ) {
        cloudDb.findReleaseBySlug(slug)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND,
                        "Published demo '" + slug + "' not found."));
        String text = body != null && body.get("text") instanceof String s ? s.trim() : "";
        if (text.isBlank()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Comment text is required.");
        }
        if (text.length() > 500) {
            text = text.substring(0, 500);
        }
        double ts = (body.get("timestamp_sec") instanceof Number n && Double.isFinite(n.doubleValue()))
                ? Math.max(0.0, n.doubleValue()) : 0.0;
        Integer bar = body.get("bar_number") instanceof Number bn ? Math.max(1, bn.intValue()) : null;
        UserPrincipal caller = AuthContextHolder.get();
        String customName = body.get("author_name") instanceof String an && !an.isBlank() ? an.trim() : null;
        String authorId = caller.isGuest() ? AuthContextHolder.getActorQuotaKey() : caller.userId();
        String authorName = caller.isGuest()
                ? (customName != null ? customName : "Guest Listener")
                : caller.displayName();
        if (authorName.length() > 120) {
            authorName = authorName.substring(0, 120);
        }
        CloudDatabaseService.ReleaseCommentRecord rec = cloudDb.addReleaseComment(
                slug, authorId, authorName, ts, bar, text
        );
        Map<String, Object> out = new LinkedHashMap<>(ReleaseDtoMapper.toCommentMap(rec));
        out.put("comments_count", cloudDb.listReleaseComments(slug).size());
        return out;
    }

    @DeleteMapping("/api/share/{slug}/comments/{commentId}")
    public Map<String, Object> deleteShareComment(
            @PathVariable("slug") String slug,
            @PathVariable("commentId") String commentId
    ) {
        CloudDatabaseService.PublishedReleaseRecord rel = cloudDb.findReleaseBySlug(slug)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND,
                        "Published demo '" + slug + "' not found."));
        CloudDatabaseService.ReleaseCommentRecord cmt = cloudDb.findReleaseComment(commentId)
                .filter(c -> slug.equals(c.shareSlug()))
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Comment not found."));

        UserPrincipal caller = AuthContextHolder.get();
        String actorKey = AuthContextHolder.getActorQuotaKey();
        boolean isCommentAuthor = actorKey.equals(cmt.authorId()) || (!caller.isGuest() && caller.userId().equals(cmt.authorId()));
        boolean isReleaseOwner = !caller.isGuest() && caller.userId().equals(rel.ownerId());
        if (!isCommentAuthor && !isReleaseOwner) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "You do not have permission to delete this comment.");
        }
        cloudDb.deleteReleaseComment(commentId);
        return Map.of(
                "status", "deleted",
                "comment_id", commentId,
                "comments_count", cloudDb.listReleaseComments(slug).size()
        );
    }

    @GetMapping("/api/share/{slug}/audio")
    public ResponseEntity<byte[]> streamPublicReleaseAudio(@PathVariable("slug") String slug) {
        CloudDatabaseService.PublishedReleaseRecord rel = cloudDb.findReleaseBySlug(slug)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND,
                        "Published demo '" + slug + "' not found."));
        byte[] bytes = objectStorage.getObject(rel.masterStorageKey())
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND,
                        "Master audio asset not found in storage."));
        String ext = rel.masterFormat() != null ? rel.masterFormat().toLowerCase(Locale.ROOT) : "mp3";
        String safeSlug = slug.replaceAll("[^A-Za-z0-9_-]", "_");
        return ResponseEntity.ok()
                .header(HttpHeaders.CONTENT_TYPE, contentTypeForFormat(ext))
                .header(HttpHeaders.CONTENT_DISPOSITION, "inline; filename=\"" + safeSlug + "." + ext + "\"")
                .body(bytes);
    }

    private Optional<ProjectState> loadOrRehydrateProject(String projectId) {
        return projectAccess.findOrRehydrate(projectId);
    }

    private void persistProjectRecord(ProjectState p, String storageKey) {
        projectAccess.mirrorToCloud(p, storageKey);
    }

    private static String buildLyricsSummary(ProjectState project) {
        if (project.getLyrics() == null || project.getLyrics().getLines() == null || project.getLyrics().getLines().isEmpty()) {
            return "";
        }
        StringBuilder sb = new StringBuilder();
        int count = 0;
        for (LyricLine line : project.getLyrics().getLines()) {
            if (line != null && line.getText() != null && !line.getText().isBlank()) {
                if (sb.length() > 0) sb.append('\n');
                sb.append(line.getText().trim());
                if (++count >= 8) break;
            }
        }
        return sb.toString();
    }

    private static String buildSlug(String title, String projectId) {
        String base = (title != null ? title : projectId)
                .toLowerCase(Locale.ROOT)
                .replaceAll("[^a-z0-9]+", "-")
                .replaceAll("^-+|-+$", "");
        if (base.isBlank()) base = "track";
        if (base.length() > 36) base = base.substring(0, 36);
        String suffix = UUID.randomUUID().toString().replace("-", "").substring(0, 6);
        return base + "-" + suffix;
    }

    private static String contentTypeForFormat(String format) {
        return switch (format) {
            case "flac" -> "audio/flac";
            case "wav" -> "audio/wav";
            default -> "audio/mpeg";
        };
    }
}
