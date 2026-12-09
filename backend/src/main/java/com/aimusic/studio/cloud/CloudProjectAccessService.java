package com.aimusic.studio.cloud;

import com.aimusic.studio.model.ProjectState;
import com.aimusic.studio.model.SongSection;
import com.aimusic.studio.store.ProjectStateStore;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

import java.time.Instant;
import java.util.List;
import java.util.Optional;

/**
 * Shared ownership enforcement (HTTP 403), CloudDB auto-rehydration, and project mirroring helper
 * reused consistently across REST controllers.
 */
@Service
public class CloudProjectAccessService {

    private final ProjectStateStore store;
    private final CloudDatabaseService cloudDb;
    private final ObjectMapper objectMapper;

    @Autowired
    public CloudProjectAccessService(
            ProjectStateStore store,
            @Autowired(required = false) CloudDatabaseService cloudDb,
            @Autowired(required = false) ObjectMapper objectMapper
    ) {
        this.store = store;
        this.cloudDb = cloudDb;
        this.objectMapper = objectMapper != null ? objectMapper : new ObjectMapper();
    }

    public Optional<ProjectState> findOrRehydrate(String projectId) {
        if (projectId == null || projectId.isBlank()) {
            return Optional.empty();
        }
        Optional<ProjectState> inStore = store.getProject(projectId);
        if (inStore.isPresent() || cloudDb == null) {
            return inStore;
        }
        return cloudDb.findProject(projectId).flatMap(rec -> {
            try {
                ProjectState parsed = objectMapper.readValue(rec.stateJson(), ProjectState.class);
                return Optional.of(store.saveProject(parsed));
            } catch (Exception ex) {
                return Optional.empty();
            }
        });
    }

    public void requireReadAccess(ProjectState project, String deniedMessage) {
        if (project == null) return;
        if ("public".equalsIgnoreCase(project.getVisibility())) {
            return;
        }
        requireWriteAccess(project, deniedMessage);
    }

    public void requireWriteAccess(ProjectState project, String deniedMessage) {
        if (project == null) return;
        String callerOwner = AuthContextHolder.getOwnerId();
        String owner = project.getOwnerId();
        if (owner != null && owner.startsWith("u_") && !owner.equals(callerOwner)) {
            throw new ResponseStatusException(
                    HttpStatus.FORBIDDEN,
                    deniedMessage != null ? deniedMessage : "You do not have permission to access this private cloud project."
            );
        }
    }

    public void bindOwnerOnSave(ProjectState payload, Optional<ProjectState> existing) {
        String callerOwner = AuthContextHolder.getOwnerId();
        if (existing.isPresent()) {
            ProjectState prev = existing.get();
            String prevOwner = prev.getOwnerId();
            if (prevOwner != null && prevOwner.startsWith("u_")) {
                payload.setOwnerId(prevOwner);
            } else if (callerOwner.startsWith("u_")) {
                payload.setOwnerId(callerOwner);
            } else {
                payload.setOwnerId("guest");
            }
            // Always preserve publish metadata; only PublishShareController may mutate visibility/slug/publishedAt.
            payload.setVisibility(prev.getVisibility());
            payload.setShareSlug(prev.getShareSlug());
            payload.setPublishedAt(prev.getPublishedAt());
        } else {
            // Never accept spoofed cross-user owner_id or publish slug/timestamp when creating/forking a brand new project.
            payload.setOwnerId(callerOwner);
            String reqVis = payload.getVisibility();
            payload.setVisibility("public".equalsIgnoreCase(reqVis) ? "public" : "private");
            payload.setShareSlug(null);
            payload.setPublishedAt(null);
        }
    }

    public Optional<CloudDatabaseService.CloudProjectRecord> findCloudRecord(String projectId) {
        return cloudDb != null ? cloudDb.findProject(projectId) : Optional.empty();
    }

    public void requireAudioRefReadAccess(String ref, String deniedMessage) {
        requireAudioRefReadAccess(ref, null, deniedMessage);
    }

    public void requireAudioRefReadAccess(String ref, String activeProjectId, String deniedMessage) {
        if (ref == null || ref.isBlank() || !ref.startsWith("mem://")) {
            return;
        }
        if (ref.length() > 256 || ref.contains("..") || !ref.matches("^mem://[A-Za-z0-9_./-]+$")) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid audio asset reference.");
        }
        String assetPid = ProjectStateStore.extractProjectIdFromAudioRef(ref);
        String msg = deniedMessage != null ? deniedMessage : "You do not have permission to access this audio asset.";
        if (assetPid == null || assetPid.isBlank()) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, msg);
        }
        Optional<ProjectState> ownerProject = findOrRehydrate(assetPid);
        if (ownerProject.isPresent()) {
            requireReadAccess(ownerProject.get(), msg);
            return;
        }
        Optional<CloudDatabaseService.CloudProjectRecord> cloudRec = findCloudRecord(assetPid);
        if (cloudRec.isPresent()) {
            if ("public".equalsIgnoreCase(cloudRec.get().visibility())) {
                return;
            }
            String owner = cloudRec.get().ownerId();
            String callerOwner = AuthContextHolder.getOwnerId();
            if (owner != null && owner.startsWith("u_") && !owner.equals(callerOwner)) {
                throw new ResponseStatusException(HttpStatus.FORBIDDEN, msg);
            }
            return;
        }
        if (activeProjectId == null || !activeProjectId.equals(assetPid)) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, msg);
        }
    }

    public void requireProjectAudioRefsAccess(ProjectState state, String selfProjectId) {
        if (state == null) return;
        for (String ref : store.collectAudioRefs(state)) {
            if (ref.contains("..")) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid audio asset reference.");
            }
            String refPid = ProjectStateStore.extractProjectIdFromAudioRef(ref);
            if (refPid == null || refPid.isBlank()) {
                throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Unmapped audio asset reference.");
            }
            if (!refPid.equals(selfProjectId)) {
                requireAudioRefReadAccess(
                        ref,
                        selfProjectId,
                        "Cannot reference audio assets from another creator's private project."
                );
            }
        }
    }

    public void validateBarBounds(ProjectState state) {
        if (state == null) return;
        if (state.getSongStructure() != null) {
            validateTotalBarsRange(state.getSongStructure().getTotalBars(), "song_structure.total_bars");
            validateSectionsBounds(state.getSongStructure().getSections());
        }
        if (state.getAnalysis() != null) {
            validateTotalBarsRange(state.getAnalysis().getBars(), "analysis.bars");
        }
    }

    public void validateTotalBarsRange(Integer totalBars, String fieldName) {
        if (totalBars == null) return;
        if (totalBars < 1 || totalBars > 256) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, fieldName + " must be between 1 and 256.");
        }
    }

    public void validateSectionsBounds(List<SongSection> sections) {
        if (sections == null || sections.isEmpty()) return;
        long totalSectionBars = 0;
        for (SongSection sec : sections) {
            if (sec == null) continue;
            if (sec.getBars() < 1 || sec.getBars() > 256) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Section bars must be between 1 and 256.");
            }
            if (sec.getStartBar() < 1 || sec.getStartBar() > 256) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Section start_bar must be between 1 and 256.");
            }
            if ((long) sec.getStartBar() + sec.getBars() - 1L > 256L) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Section range must not exceed 256 bars.");
            }
            totalSectionBars += sec.getBars();
            if (totalSectionBars > 256L) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Total section bars must not exceed 256.");
            }
        }
    }

    public void mirrorToCloud(ProjectState p, String storageKeyOverride) {
        if (cloudDb == null || p == null || p.getProjectId() == null) return;
        try {
            String resolvedStorageKey = storageKeyOverride;
            if (resolvedStorageKey == null) {
                resolvedStorageKey = cloudDb.findProject(p.getProjectId())
                        .map(CloudDatabaseService.CloudProjectRecord::storageKey)
                        .orElse(null);
            }
            String json = objectMapper.writeValueAsString(p);
            cloudDb.upsertProject(new CloudDatabaseService.CloudProjectRecord(
                    p.getProjectId(),
                    p.getOwnerId() != null ? p.getOwnerId() : "guest",
                    p.getTitle() != null ? p.getTitle() : "Untitled Project",
                    p.getConfig() != null && p.getConfig().getGenre() != null ? p.getConfig().getGenre() : "Pop",
                    p.getVisibility() != null ? p.getVisibility() : "private",
                    p.getShareSlug(),
                    p.getPublishedAt(),
                    resolvedStorageKey,
                    p.getUpdatedAt() != null ? p.getUpdatedAt() : Instant.now().toString(),
                    json
            ));
        } catch (Exception ignored) {
        }
    }
}
