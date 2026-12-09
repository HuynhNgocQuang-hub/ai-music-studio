package com.aimusic.studio.agents;

import com.aimusic.studio.config.AppProperties;
import com.aimusic.studio.model.ChordEvent;
import com.aimusic.studio.model.MasteringSettings;
import com.aimusic.studio.model.ProjectConfig;
import com.aimusic.studio.model.ProjectLyrics;
import com.aimusic.studio.model.ProjectState;
import com.aimusic.studio.model.QAStatus;
import com.aimusic.studio.model.TrackState;
import com.aimusic.studio.store.ProjectStateStore;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.BiConsumer;
import java.util.function.Supplier;

@Service
public class AgentOrchestrator {

    private static final Logger log = LoggerFactory.getLogger(AgentOrchestrator.class);
    private static final Set<String> TERMINAL_EVENTS = Set.of("completed", "error");
    private static final Set<String> TERMINAL_JOB_STATUSES = Set.of("completed", "failed", "timeout", "cancelled");

    public static class JobCancelledException extends RuntimeException {
        public JobCancelledException(String message) { super(message); }
    }

    public static class JobTimeoutException extends RuntimeException {
        public JobTimeoutException(String message) { super(message); }
    }

    public record SseEventRecord(String eventName, Map<String, Object> payload) {}

    public static class JobRuntime {
        private final String jobId;
        private final String projectId;
        private final String jobType;
        private volatile String ownerId;
        private volatile String status = "running";
        private volatile String error;
        private volatile ProjectState resultState;
        private volatile Thread workerThread;
        private boolean committing = false;
        private final AtomicBoolean cancelled = new AtomicBoolean(false);
        private final AtomicBoolean timedOut = new AtomicBoolean(false);
        private final List<SseEventRecord> history = new ArrayList<>();
        private final List<SseEmitter> subscribers = new CopyOnWriteArrayList<>();

        public JobRuntime(String jobId, String projectId, String jobType) {
            this.jobId = jobId;
            this.projectId = projectId;
            this.jobType = jobType;
        }

        public String getJobId() { return jobId; }
        public String getProjectId() { return projectId; }
        public String getJobType() { return jobType; }
        public String getOwnerId() { return ownerId; }
        public void setOwnerId(String ownerId) { this.ownerId = ownerId; }
        public String getStatus() { return status; }
        public void setStatus(String status) { this.status = status; }
        public String getError() { return error; }
        public void setError(String error) { this.error = error; }
        public ProjectState getResultState() { return resultState; }
        public void setResultState(ProjectState resultState) { this.resultState = resultState; }
        public void setWorkerThread(Thread workerThread) { this.workerThread = workerThread; }
        public void interruptWorker() {
            Thread t = this.workerThread;
            if (t != null) {
                t.interrupt();
            }
        }
        public AtomicBoolean getCancelled() { return cancelled; }
        public AtomicBoolean getTimedOut() { return timedOut; }
        public boolean isCommitting() { return committing; }
        public void setCommitting(boolean committing) { this.committing = committing; }

        public void publish(String eventName, Map<String, Object> payload, ObjectMapper mapper) {
            boolean terminal = TERMINAL_EVENTS.contains(eventName);
            List<SseEmitter> targets;
            synchronized (this) {
                if (terminal && history.stream().anyMatch(e -> TERMINAL_EVENTS.contains(e.eventName()))) {
                    return;
                }
                if ("completed".equals(eventName) && "running".equals(status)) {
                    status = "completed";
                }
                SseEventRecord rec = new SseEventRecord(eventName, payload);
                history.add(rec);
                targets = new ArrayList<>(subscribers);
                if (terminal) {
                    subscribers.clear();
                }
            }
            String json;
            try {
                json = mapper.writeValueAsString(payload);
            } catch (Exception ex) {
                json = null;
            }
            for (SseEmitter emitter : targets) {
                synchronized (emitter) {
                    try {
                        if (json != null) {
                            emitter.send(SseEmitter.event().name(eventName).data(json));
                        }
                        if (terminal) {
                            emitter.complete();
                        }
                    } catch (Exception ex) {
                        subscribers.remove(emitter);
                    }
                }
            }
        }

        public SseEmitter subscribe(ObjectMapper mapper) {
            SseEmitter emitter = new SseEmitter(120_000L);
            List<SseEventRecord> backlog;
            boolean finished;
            synchronized (emitter) {
                synchronized (this) {
                    backlog = new ArrayList<>(history);
                    finished = backlog.stream().anyMatch(e -> TERMINAL_EVENTS.contains(e.eventName()))
                            || !"running".equals(status);
                    if (!finished) {
                        subscribers.add(emitter);
                        emitter.onCompletion(() -> subscribers.remove(emitter));
                        emitter.onTimeout(() -> {
                            subscribers.remove(emitter);
                            synchronized (emitter) {
                                emitter.complete();
                            }
                        });
                        emitter.onError(ex -> subscribers.remove(emitter));
                    }
                }

                try {
                    for (SseEventRecord rec : backlog) {
                        String json = mapper.writeValueAsString(rec.payload());
                        emitter.send(SseEmitter.event().name(rec.eventName()).data(json));
                        if (TERMINAL_EVENTS.contains(rec.eventName())) {
                            emitter.complete();
                            return emitter;
                        }
                    }
                    if (finished) {
                        emitter.complete();
                    }
                } catch (Exception ex) {
                    subscribers.remove(emitter);
                    emitter.completeWithError(ex);
                }
            }
            return emitter;
        }
    }

    private final ComposerAgent composer;
    private final ArrangerAgent arranger;
    private final CoachLyricistAgent coachLyricist;
    private final QaReviewerAgent qa;
    private final ProjectStateStore store;
    private final ObjectMapper objectMapper;
    private final double defaultTimeoutSeconds;
    private final int maxQaIterations;
    private final VocalSynthesisService vocalSynthesisService;

    private final ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor();
    private final ScheduledExecutorService scheduler = createScheduler();

    private static ScheduledExecutorService createScheduler() {
        ScheduledThreadPoolExecutor scheduler = new ScheduledThreadPoolExecutor(2, r -> {
            Thread t = new Thread(r, "orchestrator-timer");
            t.setDaemon(true);
            return t;
        });
        scheduler.setRemoveOnCancelPolicy(true);
        return scheduler;
    }
    private final ConcurrentHashMap<String, JobRuntime> jobs = new ConcurrentHashMap<>();

    @jakarta.annotation.PreDestroy
    public void shutdown() {
        executor.shutdownNow();
        scheduler.shutdownNow();
    }

    @Autowired
    public AgentOrchestrator(
            ComposerAgent composer,
            ArrangerAgent arranger,
            CoachLyricistAgent coachLyricist,
            QaReviewerAgent qa,
            ProjectStateStore store,
            ObjectMapper objectMapper,
            AppProperties properties,
            @Autowired(required = false) VocalSynthesisService vocalSynthesisService
    ) {
        this.composer = composer;
        this.arranger = arranger;
        this.coachLyricist = coachLyricist;
        this.qa = qa;
        this.store = store;
        this.objectMapper = objectMapper;
        this.defaultTimeoutSeconds = properties.getJobTimeoutSeconds();
        this.maxQaIterations = Math.max(1, properties.getMaxQaIterations());
        this.vocalSynthesisService = vocalSynthesisService;
    }

    public AgentOrchestrator(
            ComposerAgent composer,
            ArrangerAgent arranger,
            CoachLyricistAgent coachLyricist,
            QaReviewerAgent qa,
            ProjectStateStore store,
            ObjectMapper objectMapper,
            double defaultTimeoutSeconds,
            int maxQaIterations
    ) {
        this.composer = composer;
        this.arranger = arranger;
        this.coachLyricist = coachLyricist;
        this.qa = qa;
        this.store = store;
        this.objectMapper = objectMapper;
        this.defaultTimeoutSeconds = defaultTimeoutSeconds;
        this.maxQaIterations = Math.max(1, maxQaIterations);
        this.vocalSynthesisService = null;
    }

    // --- Async HTTP Job Launchers ---

    public JobRuntime startGenerateJob(ProjectState initialState, ProjectConfig configOverride,
                                       LlmContextHolder.LlmOverrides llmOverrides) {
        return launchJob(initialState.getProjectId(), "generate", initialState, llmOverrides,
                (job, cb) -> runGenerate(initialState, configOverride, job.getJobId(),
                        cb, job.getCancelled(), job.getTimedOut(), defaultTimeoutSeconds));
    }

    public JobRuntime startRegenerateTrackJob(ProjectState initialState, String targetTrack, String instrument,
                                              LlmContextHolder.LlmOverrides llmOverrides) {
        return launchJob(initialState.getProjectId(), "regenerate_track", initialState, llmOverrides,
                (job, cb) -> runRegenerateTrack(initialState, targetTrack, instrument, job.getJobId(),
                        cb, job.getCancelled(), job.getTimedOut(), defaultTimeoutSeconds));
    }

    public JobRuntime startRearrangeJob(ProjectState initialState, List<ChordEvent> chords, List<String> lockedTracks,
                                        LlmContextHolder.LlmOverrides llmOverrides) {
        return startRearrangeJob(initialState, chords, null, null, lockedTracks, llmOverrides);
    }

    public JobRuntime startRearrangeJob(ProjectState initialState, List<ChordEvent> chords,
                                        List<com.aimusic.studio.model.SongSection> sections,
                                        Integer totalBars, List<String> lockedTracks,
                                        LlmContextHolder.LlmOverrides llmOverrides) {
        return launchJob(initialState.getProjectId(), "rearrange", initialState, llmOverrides,
                (job, cb) -> runRearrange(initialState, chords, sections, totalBars, lockedTracks, job.getJobId(),
                        cb, job.getCancelled(), job.getTimedOut(), defaultTimeoutSeconds));
    }

    private JobRuntime launchJob(
            String projectId,
            String jobType,
            ProjectState initialState,
            LlmContextHolder.LlmOverrides llmOverrides,
            java.util.function.BiFunction<JobRuntime, BiConsumer<String, Map<String, Object>>, ProjectState> work
    ) {
        String jobId = "job_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        JobRuntime job = new JobRuntime(jobId, projectId, jobType);
        if (initialState != null && initialState.getOwnerId() != null && !initialState.getOwnerId().isBlank()) {
            job.setOwnerId(initialState.getOwnerId());
        } else {
            String authOwner = com.aimusic.studio.cloud.AuthContextHolder.getOwnerId();
            if (authOwner != null && !authOwner.isBlank() && !"guest".equals(authOwner)) {
                job.setOwnerId(authOwner);
            }
        }
        jobs.put(jobId, job);
        syncJobToStore(job);

        ProjectState prevCopy = deepCopy(initialState);
        AtomicBoolean persisted = new AtomicBoolean(false);
        BiConsumer<String, Map<String, Object>> jobCallback = (ev, payload) -> {
            if ("completed".equals(ev)) {
                Object psObj = payload.get("project_state");
                if (!(psObj instanceof ProjectState updated)) {
                    return;
                }
                if (!commitCompletion(job, projectId, prevCopy, updated, persisted)) {
                    return;
                }
                job.publish(ev, payload, objectMapper);
                return;
            }
            if (!"error".equals(ev)) {
                synchronized (job) {
                    if (TERMINAL_JOB_STATUSES.contains(job.getStatus()) || job.getCancelled().get() || job.getTimedOut().get()) {
                        return;
                    }
                }
            }
            job.publish(ev, payload, objectMapper);
        };

        executor.submit(() -> {
            job.setWorkerThread(Thread.currentThread());
            LlmContextHolder.set(llmOverrides);
            try {
                ProjectState updated = work.apply(job, jobCallback);
                commitCompletion(job, projectId, prevCopy, updated, persisted);
            } catch (JobCancelledException ex) {
                synchronized (job) {
                    if (!TERMINAL_JOB_STATUSES.contains(job.getStatus())) {
                        job.setStatus("cancelled");
                        if (job.getError() == null) {
                            job.setError("Job cancelled by user.");
                        }
                    }
                }
            } catch (JobTimeoutException ex) {
                synchronized (job) {
                    if (!TERMINAL_JOB_STATUSES.contains(job.getStatus())) {
                        job.setStatus("timeout");
                        job.setError(ex.getMessage());
                    }
                }
            } catch (Exception ex) {
                log.error("Job {} failed: {}", jobId, ex.getMessage(), ex);
                synchronized (job) {
                    if (!TERMINAL_JOB_STATUSES.contains(job.getStatus())) {
                        job.setStatus("failed");
                        job.setError(ex.getMessage());
                    }
                }
            } finally {
                job.setWorkerThread(null);
                LlmContextHolder.clear();
                Thread.interrupted();
                syncJobToStore(job);
                scheduleJobEviction(jobId, job);
            }
        });

        return job;
    }

    private boolean commitCompletion(
            JobRuntime job,
            String projectId,
            ProjectState prevCopy,
            ProjectState updated,
            AtomicBoolean persisted
    ) {
        boolean shouldPersist;
        synchronized (job) {
            if (!"running".equals(job.getStatus()) || job.getCancelled().get()
                    || job.getTimedOut().get() || job.isCommitting()) {
                return false;
            }
            job.setCommitting(true);
            shouldPersist = persisted.compareAndSet(false, true);
        }
        try {
            if (shouldPersist && store != null) {
                store.pushUndo(projectId, prevCopy);
                store.saveProject(updated);
            }
            synchronized (job) {
                if (!"running".equals(job.getStatus()) || job.getCancelled().get() || job.getTimedOut().get()) {
                    return false;
                }
                job.setResultState(updated);
                job.setStatus("completed");
            }
            syncJobToStore(job);
            return true;
        } finally {
            synchronized (job) {
                job.setCommitting(false);
            }
        }
    }

    private void scheduleJobEviction(String jobId, JobRuntime job) {
        if (jobs.size() > 256) {
            jobs.entrySet().removeIf(e -> !"running".equals(e.getValue().getStatus()) && e.getValue() != job);
        }
        scheduler.schedule(() -> jobs.remove(jobId, job), 15, TimeUnit.MINUTES);
    }

    public Optional<JobRuntime> getJob(String jobId) {
        return Optional.ofNullable(jobs.get(jobId));
    }

    public Optional<SseEmitter> subscribeEvents(String jobId) {
        JobRuntime job = jobs.get(jobId);
        if (job == null) return Optional.empty();
        return Optional.of(job.subscribe(objectMapper));
    }

    public boolean cancelJob(String jobId) {
        JobRuntime job = jobs.get(jobId);
        if (job == null) {
            if (store != null) {
                Optional<Map<String, Object>> stored = store.getJob(jobId);
                if (stored.isPresent()) {
                    String storedStatus = String.valueOf(stored.get().getOrDefault("status", ""));
                    if (TERMINAL_JOB_STATUSES.contains(storedStatus)) {
                        return false;
                    }
                    store.setCancelFlag(jobId, 3600);
                    Map<String, Object> updated = new LinkedHashMap<>(stored.get());
                    updated.put("status", "cancelled");
                    store.setJob(jobId, updated, 3600);
                    return true;
                }
            }
            return false;
        }
        synchronized (job) {
            if (TERMINAL_JOB_STATUSES.contains(job.getStatus()) || job.isCommitting()) {
                return false;
            }
            job.getCancelled().set(true);
            job.setStatus("cancelled");
            job.setError("Job cancelled by user.");
        }
        job.publish("error", mapOf(
                "job_id", jobId,
                "code", "cancelled",
                "message", "Job cancelled by user."
        ), objectMapper);
        job.interruptWorker();
        if (store != null) {
            store.setCancelFlag(jobId, 3600);
        }
        syncJobToStore(job);
        return true;
    }

    private void syncJobToStore(JobRuntime job) {
        if (store == null) return;
        String statusSnap;
        String errorSnap;
        synchronized (job) {
            statusSnap = job.getStatus();
            errorSnap = job.getError();
        }
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("job_id", job.getJobId());
        data.put("project_id", job.getProjectId());
        data.put("job_type", job.getJobType());
        data.put("status", statusSnap);
        if (job.getOwnerId() != null && !job.getOwnerId().isBlank()) {
            data.put("owner_id", job.getOwnerId());
        }
        if (errorSnap != null) data.put("error", errorSnap);
        store.setJob(job.getJobId(), data, 3600);
    }

    // --- Core Multi-Agent Workflows (also directly testable) ---

    public ProjectState runGenerate(
            ProjectState projectState,
            ProjectConfig configOverride,
            String jobId,
            BiConsumer<String, Map<String, Object>> callback,
            AtomicBoolean cancelToken,
            AtomicBoolean timeoutFlag,
            double timeoutSeconds
    ) {
        String jid = jobId != null ? jobId : "job_" + UUID.randomUUID().toString().replace("-", "").substring(0, 10);
        ProjectState state = deepCopy(projectState);
        if (configOverride != null) {
            mergeConfig(state.getConfig(), configOverride);
            if (configOverride.getTitle() != null && !configOverride.getTitle().isBlank()) {
                state.setTitle(configOverride.getTitle());
            }
        }
        if ("beat_prompt".equalsIgnoreCase(state.getConfig().getGenerationMode())) {
            if ("preserve".equalsIgnoreCase(state.getConfig().getMelodyMode())) {
                state.getConfig().setMelodyMode("enhance");
            }
            if (state.getConfig().getEnableLeadKaraoke() == null
                    && !Boolean.TRUE.equals(state.getConfig().getEnableAiVocals())) {
                state.getConfig().setEnableLeadKaraoke(false);
            }
            if (state.getConfig().getIncludeLead() == null) {
                state.getConfig().setIncludeLead(true);
            }
            if (state.getTracks() != null && state.getTracks().get("vocal") != null
                    && !Boolean.TRUE.equals(state.getConfig().getEnableAiVocals())) {
                TrackState vocalTrack = state.getTracks().get("vocal");
                String rawRef = state.getAudioAssets() != null ? state.getAudioAssets().getRawInputRef() : null;
                if ((rawRef == null || rawRef.isBlank()) && (vocalTrack.getClips() == null || vocalTrack.getClips().isEmpty())) {
                    vocalTrack.setMute(true);
                }
            }
        }

        return executeWithTimeout(jid, timeoutSeconds, timeoutFlag, cancelToken, callback, () -> {
            long startedNanos = System.nanoTime();
            ProjectState bestState = null;
            QaReviewerAgent.QaReport bestReport = null;
            String qaFeedback = null;
            String nextStage = "composer";

            for (int iteration = 1; iteration <= maxQaIterations; iteration++) {
                checkGuards(jid, cancelToken, timeoutFlag);
                if ("composer".equals(nextStage)) {
                    emit(callback, "agent_step", mapOf(
                            "job_id", jid,
                            "agent", "composer",
                            "step", "compose",
                            "iteration", iteration,
                            "message", "Composer designing harmony & structure",
                            "progress", iteration == 1 ? 20 : 55
                    ));
                    ComposerAgent.ComposeResult compOut = composer.compose(state, qaFeedback);
                    checkGuards(jid, cancelToken, timeoutFlag);
                    state.setSongStructure(compOut.songStructure());
                    state.setMelodyNotes(compOut.melodyNotes());
                    state.getConfig().setUserPrompt(compOut.sanitizedPrompt());
                    if ("auto".equalsIgnoreCase(state.getConfig().getMotifPosition())) {
                        state.getConfig().setMotifPosition(compOut.motifPosition());
                    }
                }

                emit(callback, "agent_step", mapOf(
                        "job_id", jid,
                        "agent", "arranger",
                        "step", "arrange",
                        "iteration", iteration,
                        "message", "Arranger generating MIDI tracks (drums, bass, harmony)",
                        "progress", iteration == 1 ? 50 : 72
                ));
                Map<String, TrackState> tracks = arranger.arrange(
                        state, state.getMelodyNotes(), null, null, null, qaFeedback);
                checkGuards(jid, cancelToken, timeoutFlag);
                state.setTracks(tracks);

                ProjectConfig cfg = state.getConfig();
                boolean isFullSong = "full_song".equalsIgnoreCase(cfg.getOutputMode());
                boolean leadKaraokeEnabled = Boolean.TRUE.equals(cfg.getEnableLeadKaraoke());
                boolean leadKaraokeDisabled = Boolean.FALSE.equals(cfg.getEnableLeadKaraoke());
                boolean aiVocalsEnabled = Boolean.TRUE.equals(cfg.getEnableAiVocals());
                boolean includeLyrics = cfg.getIncludeLyrics() != null
                        ? (cfg.getIncludeLyrics() && (isFullSong || leadKaraokeEnabled || aiVocalsEnabled))
                        : ((isFullSong && (!leadKaraokeDisabled || aiVocalsEnabled)) || leadKaraokeEnabled || aiVocalsEnabled);
                if (iteration == 1 && includeLyrics) {
                    emit(callback, "agent_step", mapOf(
                            "job_id", jid,
                            "agent", "lyricist",
                            "step", "suggest_lyrics",
                            "iteration", iteration,
                            "message", "Lyricist aligning lyrics to sections",
                            "progress", 65
                    ));
                    String lang = state.getConfig().getLanguage() != null ? state.getConfig().getLanguage() : "vi";
                    ProjectLyrics lyrics = coachLyricist.suggestLyrics(state, lang, state.getConfig().getMood(), null);
                    checkGuards(jid, cancelToken, timeoutFlag);
                    state.setLyrics(lyrics);
                }

                TrackState existingVocal = state.getTracks() != null ? state.getTracks().get("vocal") : null;
                boolean hasUserVocalClips = existingVocal != null && existingVocal.getClips() != null
                        && existingVocal.getClips().stream().anyMatch(c -> c != null
                                && (c.getId() == null || !c.getId().startsWith("clip_ai_vocal_")));
                String existingRawRef = state.getAudioAssets() != null ? state.getAudioAssets().getRawInputRef() : null;
                boolean hasUserRawVocal = existingRawRef != null && !existingRawRef.isBlank();
                boolean explicitDisableAiVocal = Boolean.FALSE.equals(cfg.getEnableAiVocals());
                boolean wantsAiVocals = vocalSynthesisService != null && iteration == 1
                        && (Boolean.TRUE.equals(cfg.getEnableAiVocals())
                            || (isFullSong && includeLyrics && !"beat_prompt".equalsIgnoreCase(cfg.getGenerationMode())
                                && !hasUserVocalClips && !hasUserRawVocal && !explicitDisableAiVocal));
                if (wantsAiVocals) {
                    emit(callback, "agent_step", mapOf(
                            "job_id", jid,
                            "agent", "vocal_synth",
                            "step", "synthesize_vocals",
                            "iteration", iteration,
                            "message", "Synthesizing AI vocal track with Google Gemini",
                            "progress", 72
                    ));
                    VocalSynthesisService.SynthesisOutcome synthOut;
                    try {
                        synthOut = vocalSynthesisService.populateFullSongVocals(state);
                    } catch (InterruptedException ex) {
                        Thread.currentThread().interrupt();
                        throw new JobCancelledException("Job interrupted during vocal synthesis.");
                    }
                    checkGuards(jid, cancelToken, timeoutFlag);
                    if (synthOut.usedGeminiAudio()) {
                        emit(callback, "agent_step", mapOf(
                                "job_id", jid,
                                "agent", "vocal_synth",
                                "step", "vocal_ready",
                                "iteration", iteration,
                                "message", synthOut.note(),
                                "progress", 78
                        ));
                    }
                }

                emit(callback, "agent_step", mapOf(
                        "job_id", jid,
                        "agent", "qa",
                        "step", "review",
                        "iteration", iteration,
                        "message", String.format("QA reviewing harmony & mastering (iteration %d/%d)", iteration, maxQaIterations),
                        "progress", 82
                ));
                QaReviewerAgent.QaReport report = qa.review(state, null);
                checkGuards(jid, cancelToken, timeoutFlag);

                if (bestReport == null || report.score() >= bestReport.score()) {
                    bestReport = report;
                    bestState = deepCopy(state);
                }

                if (report.approved()) {
                    checkGuards(jid, cancelToken, timeoutFlag);
                    applyQaAndMastering(state, report, iteration, false);
                    double elapsed = Math.round(((System.nanoTime() - startedNanos) / 1_000_000_000.0) * 1000.0) / 1000.0;
                    emit(callback, "progress", mapOf(
                            "job_id", jid, "progress", 100, "stage", "done", "elapsed_sec", elapsed));
                    emit(callback, "completed", mapOf(
                            "job_id", jid,
                            "project_id", state.getProjectId(),
                            "status", "completed",
                            "fallback_used", false,
                            "qa_status", state.getQaStatus(),
                            "project_state", state
                    ));
                    return state;
                }

                qaFeedback = report.feedback();
                nextStage = report.fixTarget() != null ? report.fixTarget() : "arranger";
                if (iteration < maxQaIterations) {
                    emit(callback, "qa_retry", mapOf(
                            "job_id", jid,
                            "iteration", iteration,
                            "max_iterations", maxQaIterations,
                            "issues", report.issues(),
                            "feedback", report.feedback(),
                            "fix_target", nextStage
                    ));
                }
            }

            // Best-effort Fallback after max QA iterations
            checkGuards(jid, cancelToken, timeoutFlag);
            applyQaAndMastering(bestState, bestReport, maxQaIterations, true);
            emit(callback, "fallback_warning", mapOf(
                    "job_id", jid,
                    "message", "QA reached max iterations; returning best-effort arrangement for Studio refinement.",
                    "issues", bestReport.issues(),
                    "iterations", maxQaIterations
            ));
            double elapsed = Math.round(((System.nanoTime() - startedNanos) / 1_000_000_000.0) * 1000.0) / 1000.0;
            emit(callback, "progress", mapOf(
                    "job_id", jid, "progress", 100, "stage", "done_fallback", "elapsed_sec", elapsed));
            emit(callback, "completed", mapOf(
                    "job_id", jid,
                    "project_id", bestState.getProjectId(),
                    "status", "completed",
                    "fallback_used", true,
                    "qa_status", bestState.getQaStatus(),
                    "project_state", bestState
            ));
            return bestState;
        });
    }

    public ProjectState runRegenerateTrack(
            ProjectState projectState,
            String targetTrack,
            String instrument,
            String jobId,
            BiConsumer<String, Map<String, Object>> callback,
            AtomicBoolean cancelToken,
            AtomicBoolean timeoutFlag,
            double timeoutSeconds
    ) {
        String jid = jobId != null ? jobId : "job_" + UUID.randomUUID().toString().replace("-", "").substring(0, 10);
        ProjectState state = deepCopy(projectState);
        String trackKey = targetTrack.toLowerCase(Locale.ROOT).trim();

        return executeWithTimeout(jid, timeoutSeconds, timeoutFlag, cancelToken, callback, () -> {
            long startedNanos = System.nanoTime();
            ProjectState bestState = null;
            QaReviewerAgent.QaReport bestReport = null;
            String qaFeedback = null;

            for (int iteration = 1; iteration <= maxQaIterations; iteration++) {
                checkGuards(jid, cancelToken, timeoutFlag);
                emit(callback, "agent_step", mapOf(
                        "job_id", jid,
                        "agent", "arranger",
                        "step", "regenerate_track",
                        "target_track", trackKey,
                        "iteration", iteration,
                        "message", "Regenerating track '" + trackKey + "'",
                        "progress", 40
                ));
                Map<String, TrackState> tracks = arranger.arrange(
                        state, state.getMelodyNotes(), trackKey, instrument, null, qaFeedback);
                checkGuards(jid, cancelToken, timeoutFlag);
                state.setTracks(tracks);

                emit(callback, "agent_step", mapOf(
                        "job_id", jid,
                        "agent", "qa",
                        "step", "review_track",
                        "target_track", trackKey,
                        "iteration", iteration,
                        "message", "QA verifying regenerated '" + trackKey + "'",
                        "progress", 80
                ));
                QaReviewerAgent.QaReport report = qa.review(state, trackKey);
                checkGuards(jid, cancelToken, timeoutFlag);

                if (bestReport == null || report.score() >= bestReport.score()) {
                    bestReport = report;
                    bestState = deepCopy(state);
                }

                if (report.approved()) {
                    checkGuards(jid, cancelToken, timeoutFlag);
                    applyQaAndMastering(state, report, iteration, false);
                    double elapsed = Math.round(((System.nanoTime() - startedNanos) / 1_000_000_000.0) * 1000.0) / 1000.0;
                    emit(callback, "progress", mapOf(
                            "job_id", jid, "progress", 100, "stage", "done", "elapsed_sec", elapsed));
                    emit(callback, "completed", mapOf(
                            "job_id", jid,
                            "project_id", state.getProjectId(),
                            "status", "completed",
                            "fallback_used", false,
                            "qa_status", state.getQaStatus(),
                            "project_state", state
                    ));
                    return state;
                }

                qaFeedback = report.feedback();
                if (iteration < maxQaIterations) {
                    emit(callback, "qa_retry", mapOf(
                            "job_id", jid,
                            "iteration", iteration,
                            "max_iterations", maxQaIterations,
                            "issues", report.issues(),
                            "feedback", report.feedback(),
                            "fix_target", "arranger"
                    ));
                }
            }

            checkGuards(jid, cancelToken, timeoutFlag);
            applyQaAndMastering(bestState, bestReport, maxQaIterations, true);
            emit(callback, "fallback_warning", mapOf(
                    "job_id", jid,
                    "message", "Track '" + trackKey + "' QA reached max iterations; returning best-effort track.",
                    "issues", bestReport.issues(),
                    "iterations", maxQaIterations
            ));
            double elapsed = Math.round(((System.nanoTime() - startedNanos) / 1_000_000_000.0) * 1000.0) / 1000.0;
            emit(callback, "progress", mapOf(
                    "job_id", jid, "progress", 100, "stage", "done_fallback", "elapsed_sec", elapsed));
            emit(callback, "completed", mapOf(
                    "job_id", jid,
                    "project_id", bestState.getProjectId(),
                    "status", "completed",
                    "fallback_used", true,
                    "qa_status", bestState.getQaStatus(),
                    "project_state", bestState
            ));
            return bestState;
        });
    }

    public ProjectState runRearrange(
            ProjectState projectState,
            List<ChordEvent> chords,
            List<String> lockedTracks,
            String jobId,
            BiConsumer<String, Map<String, Object>> callback,
            AtomicBoolean cancelToken,
            AtomicBoolean timeoutFlag,
            double timeoutSeconds
    ) {
        return runRearrange(projectState, chords, null, null, lockedTracks,
                jobId, callback, cancelToken, timeoutFlag, timeoutSeconds);
    }

    public ProjectState runRearrange(
            ProjectState projectState,
            List<ChordEvent> chords,
            List<com.aimusic.studio.model.SongSection> sections,
            Integer totalBarsOverride,
            List<String> lockedTracks,
            String jobId,
            BiConsumer<String, Map<String, Object>> callback,
            AtomicBoolean cancelToken,
            AtomicBoolean timeoutFlag,
            double timeoutSeconds
    ) {
        String jid = jobId != null ? jobId : "job_" + UUID.randomUUID().toString().replace("-", "").substring(0, 10);
        ProjectState state = deepCopy(projectState);
        if (sections != null && !sections.isEmpty()) {
            state.getSongStructure().setSections(new ArrayList<>(sections));
        }
        if (chords != null && !chords.isEmpty()) {
            state.getSongStructure().setChords(new ArrayList<>(chords));
        }
        int computedMaxBar = state.getSongStructure().getTotalBars();
        if (state.getSongStructure().getChords() != null && !state.getSongStructure().getChords().isEmpty()) {
            int maxChordBar = state.getSongStructure().getChords().stream()
                    .mapToInt(ChordEvent::getBar).max().orElse(computedMaxBar);
            computedMaxBar = Math.max(computedMaxBar, maxChordBar);
        }
        if (state.getSongStructure().getSections() != null && !state.getSongStructure().getSections().isEmpty()) {
            int maxSecBar = state.getSongStructure().getSections().stream()
                    .mapToInt(s -> s.getStartBar() + Math.max(1, s.getBars()) - 1).max().orElse(computedMaxBar);
            if (sections != null && !sections.isEmpty()) {
                computedMaxBar = maxSecBar;
            } else {
                computedMaxBar = Math.max(computedMaxBar, maxSecBar);
            }
        }
        if (totalBarsOverride != null && totalBarsOverride > 0) {
            state.getSongStructure().setTotalBars(totalBarsOverride);
        } else if (computedMaxBar > 0) {
            state.getSongStructure().setTotalBars(computedMaxBar);
        }

        return executeWithTimeout(jid, timeoutSeconds, timeoutFlag, cancelToken, callback, () -> {
            long startedNanos = System.nanoTime();
            ProjectState bestState = null;
            QaReviewerAgent.QaReport bestReport = null;
            String qaFeedback = null;

            for (int iteration = 1; iteration <= maxQaIterations; iteration++) {
                checkGuards(jid, cancelToken, timeoutFlag);
                emit(callback, "agent_step", mapOf(
                        "job_id", jid,
                        "agent", "arranger",
                        "step", "rearrange",
                        "iteration", iteration,
                        "message", "Re-arranging unlocked tracks to match updated chords",
                        "progress", 45
                ));
                Map<String, TrackState> tracks = arranger.arrange(
                        state, state.getMelodyNotes(), null, null,
                        lockedTracks != null ? lockedTracks : List.of(), qaFeedback);
                checkGuards(jid, cancelToken, timeoutFlag);
                state.setTracks(tracks);

                emit(callback, "agent_step", mapOf(
                        "job_id", jid,
                        "agent", "qa",
                        "step", "review_rearrange",
                        "iteration", iteration,
                        "message", "QA checking re-arranged harmony",
                        "progress", 82
                ));
                QaReviewerAgent.QaReport report = qa.review(state, null);
                checkGuards(jid, cancelToken, timeoutFlag);

                if (bestReport == null || report.score() >= bestReport.score()) {
                    bestReport = report;
                    bestState = deepCopy(state);
                }

                if (report.approved()) {
                    checkGuards(jid, cancelToken, timeoutFlag);
                    applyQaAndMastering(state, report, iteration, false);
                    double elapsed = Math.round(((System.nanoTime() - startedNanos) / 1_000_000_000.0) * 1000.0) / 1000.0;
                    emit(callback, "progress", mapOf(
                            "job_id", jid, "progress", 100, "stage", "done", "elapsed_sec", elapsed));
                    emit(callback, "completed", mapOf(
                            "job_id", jid,
                            "project_id", state.getProjectId(),
                            "status", "completed",
                            "fallback_used", false,
                            "qa_status", state.getQaStatus(),
                            "project_state", state
                    ));
                    return state;
                }

                qaFeedback = report.feedback();
                if (iteration < maxQaIterations) {
                    emit(callback, "qa_retry", mapOf(
                            "job_id", jid,
                            "iteration", iteration,
                            "max_iterations", maxQaIterations,
                            "issues", report.issues(),
                            "feedback", report.feedback(),
                            "fix_target", "arranger"
                    ));
                }
            }

            checkGuards(jid, cancelToken, timeoutFlag);
            applyQaAndMastering(bestState, bestReport, maxQaIterations, true);
            emit(callback, "fallback_warning", mapOf(
                    "job_id", jid,
                    "message", "Rearrange QA reached max iterations; returning best-effort arrangement.",
                    "issues", bestReport.issues(),
                    "iterations", maxQaIterations
            ));
            double elapsed = Math.round(((System.nanoTime() - startedNanos) / 1_000_000_000.0) * 1000.0) / 1000.0;
            emit(callback, "progress", mapOf(
                    "job_id", jid, "progress", 100, "stage", "done_fallback", "elapsed_sec", elapsed));
            emit(callback, "completed", mapOf(
                    "job_id", jid,
                    "project_id", bestState.getProjectId(),
                    "status", "completed",
                    "fallback_used", true,
                    "qa_status", bestState.getQaStatus(),
                    "project_state", bestState
            ));
            return bestState;
        });
    }

    private ProjectState executeWithTimeout(
            String jobId,
            double timeoutSeconds,
            AtomicBoolean timeoutFlag,
            AtomicBoolean cancelToken,
            BiConsumer<String, Map<String, Object>> callback,
            Supplier<ProjectState> work
    ) {
        AtomicBoolean effectiveTimeout = timeoutFlag != null ? timeoutFlag : new AtomicBoolean(false);
        Thread workerThread = Thread.currentThread();
        long timeoutMs = Math.max(10L, (long) (timeoutSeconds * 1000.0));
        ScheduledFuture<?> watchdog = scheduler.schedule(() -> {
            effectiveTimeout.set(true);
            workerThread.interrupt();
        }, timeoutMs, TimeUnit.MILLISECONDS);
        LlmContextHolder.startJobBudget(timeoutSeconds);

        try {
            ProjectState result = work.get();
            if (effectiveTimeout.get()) {
                throw new JobTimeoutException("Job " + jobId + " timed out after " + timeoutSeconds + "s");
            }
            if (cancelToken != null && cancelToken.get()) {
                throw new JobCancelledException("Job cancelled by user.");
            }
            return result;
        } catch (JobTimeoutException ex) {
            emit(callback, "error", mapOf(
                    "job_id", jobId,
                    "code", "timeout",
                    "message", "Multi-agent job timed out after " + timeoutSeconds + "s."
            ));
            throw ex;
        } catch (JobCancelledException ex) {
            if (effectiveTimeout.get()) {
                JobTimeoutException tex = new JobTimeoutException("Job " + jobId + " timed out after " + timeoutSeconds + "s");
                emit(callback, "error", mapOf(
                        "job_id", jobId,
                        "code", "timeout",
                        "message", "Multi-agent job timed out after " + timeoutSeconds + "s."
                ));
                throw tex;
            }
            emit(callback, "error", mapOf(
                    "job_id", jobId,
                    "code", "cancelled",
                    "message", "Job cancelled by user."
            ));
            throw ex;
        } catch (Exception ex) {
            if (effectiveTimeout.get()) {
                JobTimeoutException tex = new JobTimeoutException("Job " + jobId + " timed out after " + timeoutSeconds + "s");
                emit(callback, "error", mapOf(
                        "job_id", jobId,
                        "code", "timeout",
                        "message", "Multi-agent job timed out after " + timeoutSeconds + "s."
                ));
                throw tex;
            }
            if (cancelToken != null && cancelToken.get()) {
                JobCancelledException cex = new JobCancelledException("Job cancelled by user.");
                emit(callback, "error", mapOf(
                        "job_id", jobId,
                        "code", "cancelled",
                        "message", "Job cancelled by user."
                ));
                throw cex;
            }
            emit(callback, "error", mapOf(
                    "job_id", jobId,
                    "code", "internal_error",
                    "message", ex.getMessage() != null ? ex.getMessage() : "Internal error"
            ));
            throw ex;
        } finally {
            watchdog.cancel(false);
            LlmContextHolder.clearJobBudget();
            Thread.interrupted(); // clear interrupt status if set
        }
    }

    private void checkGuards(String jobId, AtomicBoolean cancelToken, AtomicBoolean timeoutFlag) {
        if (timeoutFlag != null && timeoutFlag.get()) {
            throw new JobTimeoutException("Job " + jobId + " timed out.");
        }
        if (Thread.currentThread().isInterrupted()) {
            throw new JobCancelledException("Job interrupted.");
        }
        if (cancelToken != null && cancelToken.get()) {
            throw new JobCancelledException("Job cancelled by cancel token.");
        }
        if (store != null && store.isCancelled(jobId)) {
            if (cancelToken != null) cancelToken.set(true);
            throw new JobCancelledException("Job cancelled via store flag.");
        }
    }

    private void emit(BiConsumer<String, Map<String, Object>> callback, String eventName, Map<String, Object> payload) {
        if (callback != null) {
            callback.accept(eventName, payload);
        }
    }

    private void applyQaAndMastering(ProjectState state, QaReviewerAgent.QaReport report,
                                     int iterations, boolean fallbackUsed) {
        state.setQaStatus(new QAStatus(report.approved(), iterations, fallbackUsed, report.feedback()));
        MasteringSettings m = state.getMastering() != null ? state.getMastering() : new MasteringSettings();
        m.setAutoMixEnabled(report.autoMixEnabled());
        m.setLimiterCeilingDb(Math.min(report.limiterCeilingDb(), -1.0));
        m.setTargetLufs(report.targetLufs());
        state.setMastering(m);
        state.setVersion(state.getVersion() + 1);
    }

    private void mergeConfig(ProjectConfig target, ProjectConfig src) {
        if (src.getTitle() != null && !src.getTitle().isBlank()) target.setTitle(src.getTitle());
        if (src.getMelodyMode() != null) target.setMelodyMode(src.getMelodyMode());
        if (src.getOutputMode() != null) target.setOutputMode(src.getOutputMode());
        if (src.getStructurePreset() != null) target.setStructurePreset(src.getStructurePreset());
        if (src.getMotifPosition() != null) target.setMotifPosition(src.getMotifPosition());
        if (src.getGenre() != null) target.setGenre(src.getGenre());
        if (src.getMood() != null) target.setMood(src.getMood());
        if (src.getUserPrompt() != null) target.setUserPrompt(src.getUserPrompt());
        if (src.getEnableLeadKaraoke() != null) target.setEnableLeadKaraoke(src.getEnableLeadKaraoke());
        if (src.getIncludeLead() != null) target.setIncludeLead(src.getIncludeLead());
        if (src.getIncludeLyrics() != null) target.setIncludeLyrics(src.getIncludeLyrics());
        if (src.getLanguage() != null) target.setLanguage(src.getLanguage());
        if (src.getAddCountInTail() != null) target.setAddCountInTail(src.getAddCountInTail());
        if (src.getGenerationMode() != null) target.setGenerationMode(src.getGenerationMode());
        if (src.getEnableAiVocals() != null) target.setEnableAiVocals(src.getEnableAiVocals());
        if (src.getVocalVoice() != null) target.setVocalVoice(src.getVocalVoice());
        if (src.getGeminiMode() != null) target.setGeminiMode(src.getGeminiMode());
    }

    private ProjectState deepCopy(ProjectState state) {
        try {
            return objectMapper.readValue(objectMapper.writeValueAsBytes(state), ProjectState.class);
        } catch (Exception e) {
            throw new IllegalStateException("Failed to clone ProjectState for job isolation.", e);
        }
    }

    private static Map<String, Object> mapOf(Object... kv) {
        Map<String, Object> m = new LinkedHashMap<>();
        for (int i = 0; i + 1 < kv.length; i += 2) {
            m.put(String.valueOf(kv[i]), kv[i + 1]);
        }
        return m;
    }
}
