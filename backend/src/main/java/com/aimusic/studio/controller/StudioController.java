package com.aimusic.studio.controller;

import com.aimusic.studio.agents.CoachLyricistAgent;
import com.aimusic.studio.agents.LlmContextHolder;
import com.aimusic.studio.agents.VocalSynthesisService;
import com.aimusic.studio.audio.AudioValidationException;
import com.aimusic.studio.audio.AudioWorkerClient;
import com.aimusic.studio.audio.JavaAudioFallbackService;
import com.aimusic.studio.cloud.AuthContextHolder;
import com.aimusic.studio.cloud.CloudProjectAccessService;
import com.aimusic.studio.cloud.QuotaRateLimitService;
import com.aimusic.studio.config.AppProperties;
import com.aimusic.studio.model.AudioAssets;
import com.aimusic.studio.model.AudioClip;
import com.aimusic.studio.model.ProjectLyrics;
import com.aimusic.studio.model.ProjectState;
import com.aimusic.studio.model.TrackState;
import com.aimusic.studio.model.dto.AutoMixRequest;
import com.aimusic.studio.model.dto.AutoMixResponse;
import com.aimusic.studio.model.dto.AutoTrimVocalRequest;
import com.aimusic.studio.model.dto.AutoTrimVocalResponse;
import com.aimusic.studio.model.dto.CoachChatRequest;
import com.aimusic.studio.model.dto.CoachChatResponse;
import com.aimusic.studio.model.dto.LyricsSuggestRequest;
import com.aimusic.studio.model.dto.LyricsSuggestResponse;
import com.aimusic.studio.model.dto.OverdubFitCheckResponse;
import com.aimusic.studio.store.ProjectStateStore;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.io.IOException;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@RestController
public class StudioController {

    private static final long MAX_CHAT_AUDIO_BYTES = 20L * 1024L * 1024L;
    private static final long COACH_STREAM_TIMEOUT_MS = 120_000L;
    private static final java.util.regex.Pattern PROJECT_ID_PATTERN = java.util.regex.Pattern.compile("^[A-Za-z0-9_-]{1,80}$");
    private static final java.util.Set<String> ALLOWED_CHAT_AUDIO_MIMES = java.util.Set.of(
            "audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave",
            "audio/mpeg", "audio/mp3",
            "audio/mp4", "audio/m4a", "audio/x-m4a", "audio/aac",
            "audio/ogg", "application/ogg",
            "audio/flac", "audio/x-flac",
            "audio/webm", "video/webm",
            "application/octet-stream"
    );
    private final CoachLyricistAgent coachLyricistAgent;
    private final ProjectStateStore store;
    private final AudioWorkerClient audioWorkerClient;
    private final JavaAudioFallbackService audioFallback;
    private final ObjectMapper objectMapper;
    private final CloudProjectAccessService projectAccess;
    private final QuotaRateLimitService quotaService;
    private final VocalSynthesisService vocalSynthesisService;
    private final ExecutorService chatStreamExecutor = Executors.newCachedThreadPool(r -> {
        Thread t = new Thread(r, "coach-sse-worker");
        t.setDaemon(true);
        return t;
    });

    public StudioController(
            CoachLyricistAgent coachLyricistAgent,
            ProjectStateStore store,
            AudioWorkerClient audioWorkerClient,
            JavaAudioFallbackService audioFallback,
            ObjectMapper objectMapper
    ) {
        this(coachLyricistAgent, store, audioWorkerClient, audioFallback, objectMapper, null, null, null);
    }

    @Autowired
    public StudioController(
            CoachLyricistAgent coachLyricistAgent,
            ProjectStateStore store,
            AudioWorkerClient audioWorkerClient,
            JavaAudioFallbackService audioFallback,
            ObjectMapper objectMapper,
            @Autowired(required = false) CloudProjectAccessService projectAccess,
            @Autowired(required = false) QuotaRateLimitService quotaService,
            @Autowired(required = false) VocalSynthesisService vocalSynthesisService
    ) {
        this.coachLyricistAgent = coachLyricistAgent;
        this.store = store;
        this.audioWorkerClient = audioWorkerClient;
        this.audioFallback = audioFallback;
        this.objectMapper = objectMapper;
        this.projectAccess = projectAccess != null ? projectAccess
                : new CloudProjectAccessService(store, null, objectMapper);
        this.quotaService = quotaService;
        this.vocalSynthesisService = vocalSynthesisService;
    }

    @PostMapping("/api/lyrics/suggest")
    public LyricsSuggestResponse suggestLyrics(@RequestBody(required = false) LyricsSuggestRequest req, HttpServletRequest request) {
        if (req == null) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Request body is required");
        }
        String projectId = requireValidProjectId(req.getProjectId());
        ProjectState state = loadProjectState(projectId, req.getProjectState());
        LlmContextHolder.set(LlmContextHolder.extractFromRequest(request));
        try {
            ProjectLyrics lyrics = coachLyricistAgent.suggestLyrics(
                    state, req.getLanguage(), req.getTopic(), req.getSection());
            return new LyricsSuggestResponse(lyrics.getLanguage(), lyrics.getLines());
        } finally {
            LlmContextHolder.clear();
        }
    }

    @PostMapping("/api/coach/chat")
    public CoachChatResponse chatWithCoach(@RequestBody(required = false) CoachChatRequest req, HttpServletRequest request) {
        if (req == null) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Request body is required");
        }
        String projectId = requireValidProjectId(req.getProjectId());
        if (req.getMessage() == null || req.getMessage().isBlank()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "message is required");
        }
        ProjectState state = loadProjectState(projectId, req.getProjectState());
        byte[] attachedAudio = resolveProjectAudioIfRequested(state, req.getContext());
        LlmContextHolder.set(LlmContextHolder.extractFromRequest(request));
        try {
            return coachLyricistAgent.chatCoach(
                    state, req.getMessage(), req.getHistory(), req.getMode(),
                    req.getRoute(), req.getContext(), attachedAudio, "audio/wav");
        } finally {
            LlmContextHolder.clear();
        }
    }

    @PostMapping(value = "/api/coach/chat/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public SseEmitter chatWithCoachStream(@RequestBody(required = false) CoachChatRequest req, HttpServletRequest request) {
        if (req == null) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Request body is required");
        }
        String projectId = requireValidProjectId(req.getProjectId());
        if (req.getMessage() == null || req.getMessage().isBlank()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "message is required");
        }
        ProjectState state = loadProjectState(projectId, req.getProjectState());
        byte[] attachedAudio = resolveProjectAudioIfRequested(state, req.getContext());
        LlmContextHolder.LlmOverrides llmOverrides = LlmContextHolder.extractFromRequest(request);

        SseEmitter emitter = new SseEmitter(COACH_STREAM_TIMEOUT_MS);
        java.util.concurrent.atomic.AtomicBoolean emitterClosed = new java.util.concurrent.atomic.AtomicBoolean(false);
        emitter.onCompletion(() -> emitterClosed.set(true));
        emitter.onTimeout(() -> {
            emitterClosed.set(true);
            emitter.complete();
        });
        emitter.onError(err -> emitterClosed.set(true));
        chatStreamExecutor.execute(() -> {
            LlmContextHolder.set(llmOverrides);
            try {
                if (emitterClosed.get()) return;
                emitter.send(SseEmitter.event().name("status")
                        .data(Map.of("stage", "analyzing", "text", "Đang đọc trạng thái Mix, Hợp âm & Audio...")));

                CoachChatResponse full = coachLyricistAgent.chatCoach(
                        state, req.getMessage(), req.getHistory(), req.getMode(),
                        req.getRoute(), req.getContext(), attachedAudio, "audio/wav");

                if (emitterClosed.get()) return;
                String reply = full.getReply() != null ? full.getReply() : "";
                String[] tokens = reply.split("(?<=\\s)");
                StringBuilder batch = new StringBuilder();
                for (int i = 0; i < tokens.length; i++) {
                    batch.append(tokens[i]);
                    if ((i + 1) % 3 == 0 || i == tokens.length - 1) {
                        if (emitterClosed.get()) return;
                        emitter.send(SseEmitter.event().name("chunk")
                                .data(Map.of("text", batch.toString())));
                        batch.setLength(0);
                    }
                }
                if (emitterClosed.get()) return;
                emitter.send(SseEmitter.event().name("actions")
                        .data(Map.of(
                                "provider", full.getProvider() != null ? full.getProvider() : "mock",
                                "suggested_actions", full.getSuggestedActions() != null ? full.getSuggestedActions() : java.util.List.of())));
                if (!emitterClosed.get()) {
                    emitter.send(SseEmitter.event().name("done").data(full));
                    emitter.complete();
                }
            } catch (IllegalStateException | IOException ignored) {
                emitterClosed.set(true);
            } catch (Exception ex) {
                if (!emitterClosed.get()) {
                    try {
                        emitter.send(SseEmitter.event().name("error")
                                .data(Map.of("message", ex.getMessage() != null ? ex.getMessage() : "Chatbot stream error.")));
                    } catch (IllegalStateException | IOException ignored) {}
                    try {
                        emitter.complete();
                    } catch (IllegalStateException ignored) {}
                }
            } finally {
                LlmContextHolder.clear();
            }
        });
        return emitter;
    }

    @PostMapping(value = "/api/coach/chat/audio", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public CoachChatResponse chatWithCoachAudio(
            @RequestParam("project_id") String projectId,
            @RequestParam("message") String message,
            @RequestParam(value = "mode", defaultValue = "producer") String mode,
            @RequestParam(value = "route", defaultValue = "") String route,
            @RequestParam(value = "history", required = false) String historyJson,
            @RequestParam(value = "project_state", required = false) String projectStateJson,
            @RequestParam(value = "file", required = false) MultipartFile file,
            HttpServletRequest request
    ) throws IOException {
        String validProjectId = requireValidProjectId(projectId);
        if (message == null || message.isBlank()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "message is required");
        }
        byte[] audioBytes = null;
        String audioMime = "audio/wav";
        if (file != null && !file.isEmpty()) {
            if (file.getSize() > MAX_CHAT_AUDIO_BYTES) {
                throw new AudioValidationException("Chat audio exceeds maximum 20 MB.", HttpStatus.PAYLOAD_TOO_LARGE);
            }
            audioBytes = file.getBytes();
            audioMime = validateChatAudioMimeAndMagic(audioBytes, file.getContentType());
        }
        ProjectState clientState = null;
        if (projectStateJson != null && !projectStateJson.isBlank()) {
            try {
                clientState = objectMapper.readValue(projectStateJson, ProjectState.class);
            } catch (Exception ignored) {
            }
        }
        java.util.List<Map<String, Object>> history = java.util.List.of();
        if (historyJson != null && !historyJson.isBlank()) {
            try {
                history = objectMapper.readValue(
                        historyJson,
                        new com.fasterxml.jackson.core.type.TypeReference<>() {}
                );
            } catch (Exception ignored) {
            }
        }
        ProjectState state = loadProjectState(validProjectId, clientState);
        if (audioBytes == null) {
            audioBytes = resolveVocalBytes(state, null);
        }
        LlmContextHolder.set(LlmContextHolder.extractFromRequest(request));
        try {
            return coachLyricistAgent.chatCoach(
                    state, message, history, mode, route, null, audioBytes, audioMime);
        } finally {
            LlmContextHolder.clear();
        }
    }

    private byte[] resolveProjectAudioIfRequested(ProjectState state, Map<String, Object> context) {
        if (context == null || context.isEmpty()) return null;
        Object attach = context.get("attach_project_audio");
        if (Boolean.TRUE.equals(attach) || "true".equalsIgnoreCase(String.valueOf(attach))) {
            return resolveVocalBytes(state, null);
        }
        return null;
    }

    private static final long MAX_OVERDUB_UPLOAD_BYTES = 50L * 1024L * 1024L;

    @PostMapping(value = "/api/studio/overdub-fit-check", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public OverdubFitCheckResponse overdubFitCheck(
            @RequestParam("project_id") String projectId,
            @RequestParam("file") MultipartFile file
    ) throws IOException {
        String validProjectId = requireValidProjectId(projectId);
        if (file == null) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "file is required");
        }
        String filename = (file.getOriginalFilename() != null && !file.getOriginalFilename().isBlank())
                ? file.getOriginalFilename() : "overdub.wav";
        int dot = filename.lastIndexOf('.');
        String ext = (dot >= 0 && dot < filename.length() - 1)
                ? filename.substring(dot + 1).toLowerCase(Locale.ROOT) : "";
        if (!AppProperties.ALLOWED_AUDIO_EXTENSIONS.contains(ext)) {
            throw new AudioValidationException(
                    "Unsupported audio format '." + ext + "'. Allowed: .wav, .mp3, .m4a, .ogg, .flac",
                    HttpStatus.BAD_REQUEST);
        }
        if (file.getSize() <= 0) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Empty overdub audio file.");
        }
        if (file.getSize() > MAX_OVERDUB_UPLOAD_BYTES) {
            throw new AudioValidationException("Overdub audio exceeds maximum 50 MB.", HttpStatus.PAYLOAD_TOO_LARGE);
        }
        byte[] audioBytes = file.getBytes();
        if (audioBytes.length == 0) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Empty overdub audio file.");
        }

        ProjectState state = loadProjectState(validProjectId, null);
        projectAccess.requireWriteAccess(state, "Cannot upload overdub audio to another creator's project.");
        double bpm = state.getAnalysis() != null && state.getAnalysis().getBpm() > 0
                ? state.getAnalysis().getBpm() : 100.0;
        String key = state.getAnalysis() != null ? state.getAnalysis().getDetectedKey() : "C";
        String scale = state.getAnalysis() != null ? state.getAnalysis().getDetectedScale() : "major";

        Optional<Map<String, Object>> workerResp = audioWorkerClient.overdubFitCheck(
                audioBytes, filename, bpm, key, scale);
        if (workerResp.isPresent() && workerResp.get().containsKey("timing_offset_ms")) {
            return objectMapper.convertValue(workerResp.get(), OverdubFitCheckResponse.class);
        }
        return audioFallback.overdubFitCheck(audioBytes, bpm, key, scale);
    }

    @PostMapping("/api/studio/auto-trim-vocal")
    public AutoTrimVocalResponse autoTrimVocal(@RequestBody(required = false) AutoTrimVocalRequest req) {
        if (req == null) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Request body is required");
        }
        String projectId = requireValidProjectId(req.getProjectId());
        Optional<ProjectState> existingOpt = projectAccess.findOrRehydrate(projectId);
        existingOpt.ifPresent(prev -> projectAccess.requireWriteAccess(prev,
                "Cannot modify another creator's project."));
        ProjectState state;
        if (req.getProjectState() != null) {
            state = req.getProjectState();
            state.setProjectId(projectId);
            projectAccess.bindOwnerOnSave(state, existingOpt);
        } else {
            state = existingOpt.orElseThrow(() -> new ResponseStatusException(
                    HttpStatus.NOT_FOUND, "Project '" + projectId + "' not found."));
        }
        projectAccess.requireProjectAudioRefsAccess(state, projectId);
        double bpm = state.getAnalysis() != null && state.getAnalysis().getBpm() > 0
                ? state.getAnalysis().getBpm() : 120.0;

        byte[] defaultVocalBytes = resolveVocalBytes(state, null);
        if (defaultVocalBytes == null) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Project has no vocal audio to auto-trim.");
        }
        existingOpt.ifPresent(prev -> store.pushUndo(projectId, prev));

        TrackState vocalTrack = state.getTracks().computeIfAbsent("vocal", k -> TrackState.audioTrack(0.95, 0.0));
        if (vocalTrack.getClips() == null) {
            vocalTrack.setClips(new java.util.ArrayList<>());
        }
        if (vocalTrack.getClips().isEmpty()) {
            String prefSource = preferredVocalSourceSlot(state);
            AudioClip defaultClip = new AudioClip("clip_vocal_1", prefSource, 1.0, 0.0);
            vocalTrack.getClips().add(defaultClip);
        }

        JavaAudioFallbackService.AutoTrimAnalysis primaryAnalysis = null;
        int trimmedCount = 0;
        for (AudioClip clip : vocalTrack.getClips()) {
            if (clip == null) continue;
            byte[] clipBytes = resolveClipOwnBytes(state, clip, defaultVocalBytes);
            if (clipBytes == null) continue;
            JavaAudioFallbackService.AutoTrimAnalysis analysis = audioFallback.analyzeVocalTrimAndBeatOffset(clipBytes, bpm);
            clip.setTrimStartSec(analysis.trimStartSec());
            clip.setTrimEndSec(analysis.trimEndSec());
            clip.setOffsetMs(analysis.offsetMs());
            if (clip.getFadeInMs() <= 0.0) clip.setFadeInMs(15.0);
            if (clip.getFadeOutMs() <= 0.0) clip.setFadeOutMs(15.0);
            if (primaryAnalysis == null) primaryAnalysis = analysis;
            trimmedCount++;
        }

        state.setVersion(state.getVersion() + 1);
        ProjectState saved = store.saveProject(state);
        projectAccess.mirrorToCloud(saved, null);

        double trimStart = primaryAnalysis != null ? primaryAnalysis.trimStartSec() : 0.0;
        double trimEnd = primaryAnalysis != null ? primaryAnalysis.trimEndSec() : 0.0;
        double offsetMs = primaryAnalysis != null ? primaryAnalysis.offsetMs() : 0.0;
        String summary = (primaryAnalysis != null ? primaryAnalysis.summary() : "Auto-trimmed vocal clips.")
                + " Updated " + trimmedCount + " vocal clip(s).";

        return new AutoTrimVocalResponse(projectId, saved, summary, trimStart, trimEnd, offsetMs, trimmedCount);
    }

    @PostMapping("/api/studio/auto-mix")
    public AutoMixResponse autoMix(@RequestBody(required = false) AutoMixRequest req) {
        if (req == null) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Request body is required");
        }
        String projectId = requireValidProjectId(req.getProjectId());
        Optional<ProjectState> existingOpt = projectAccess.findOrRehydrate(projectId);
        existingOpt.ifPresent(prev -> projectAccess.requireWriteAccess(prev,
                "Cannot modify another creator's project."));
        ProjectState state;
        if (req.getProjectState() != null) {
            state = req.getProjectState();
            state.setProjectId(projectId);
            projectAccess.bindOwnerOnSave(state, existingOpt);
        } else {
            state = existingOpt.orElseThrow(() -> new ResponseStatusException(
                    HttpStatus.NOT_FOUND, "Project '" + projectId + "' not found."));
        }
        projectAccess.requireProjectAudioRefsAccess(state, projectId);
        existingOpt.ifPresent(prev -> store.pushUndo(projectId, prev));

        JavaAudioFallbackService.AutoMixResult mixResult = audioFallback.autoMixProject(state, store);
        state.setVersion(state.getVersion() + 1);
        ProjectState saved = store.saveProject(state);
        projectAccess.mirrorToCloud(saved, null);

        return new AutoMixResponse(projectId, saved, mixResult.mixNotes(), mixResult.summary());
    }

    @PostMapping("/api/studio/separate-stems")
    public Map<String, Object> separateStems(@RequestBody(required = false) Map<String, Object> req) {
        if (req == null) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Request body is required");
        }
        Object pidObj = req.get("project_id");
        String projectId = requireValidProjectId(pidObj != null ? pidObj.toString() : null);
        Optional<ProjectState> existingOpt = projectAccess.findOrRehydrate(projectId);
        ProjectState state = existingOpt.orElseThrow(() -> new ResponseStatusException(
                HttpStatus.NOT_FOUND, "Project '" + projectId + "' not found."));
        projectAccess.requireWriteAccess(state, "Cannot modify another creator's project.");
        projectAccess.requireProjectAudioRefsAccess(state, projectId);

        String explicitRef = req.get("source_ref") != null ? req.get("source_ref").toString().trim() : null;
        if (explicitRef != null && !explicitRef.isBlank()) {
            projectAccess.requireAudioRefReadAccess(
                    explicitRef,
                    projectId,
                    "Cannot separate stems from another creator's private audio asset."
            );
        }
        byte[] sourceBytes = resolveVocalBytes(state, explicitRef);
        if (sourceBytes == null) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Project has no audio asset to separate stems.");
        }

        byte[] vocalWav;
        byte[] beatWav;
        String method;
        double durationSec = 0.0;
        Optional<Map<String, Object>> workerResp = audioWorkerClient.separateStems(sourceBytes, projectId + "_input.wav");
        if (workerResp.isPresent()
                && workerResp.get().get("vocal_wav_base64") instanceof String vB64
                && workerResp.get().get("instrumental_wav_base64") instanceof String bB64) {
            vocalWav = java.util.Base64.getDecoder().decode(vB64);
            beatWav = java.util.Base64.getDecoder().decode(bB64);
            method = String.valueOf(workerResp.get().getOrDefault("method", "worker_hpss"));
            if (workerResp.get().get("duration_sec") instanceof Number num) {
                durationSec = num.doubleValue();
            }
        } else {
            JavaAudioFallbackService.StemSeparationResult fb = audioFallback.separateStemsFallback(sourceBytes);
            vocalWav = fb.vocalWav();
            beatWav = fb.beatWav();
            method = fb.method();
            durationSec = fb.durationSec();
        }

        existingOpt.ifPresent(prev -> store.pushUndo(projectId, prev));
        String vocalRef = "mem://stems/" + projectId + "_vocal.wav";
        String beatRef = "mem://stems/" + projectId + "_beat.wav";
        store.saveAudioBytes(vocalRef, vocalWav);
        store.saveAudioBytes(beatRef, beatWav);
        if (quotaService != null) {
            quotaService.addStorageBytes(AuthContextHolder.getActorQuotaKey(),
                    (long) vocalWav.length + beatWav.length);
        }

        TrackState vocalTrack = state.getTracks().computeIfAbsent("vocal", k -> TrackState.audioTrack(0.95, 0.0));
        vocalTrack.setClips(new java.util.ArrayList<>(java.util.List.of(
                new AudioClip("clip_stem_vocal", vocalRef, 1.0, 0.0)
        )));
        TrackState textureTrack = state.getTracks().computeIfAbsent("texture", k -> TrackState.audioTrack(0.85, 0.0));
        textureTrack.setClips(new java.util.ArrayList<>(java.util.List.of(
                new AudioClip("clip_stem_beat", beatRef, 1.0, 0.0)
        )));

        state.setVersion(state.getVersion() + 1);
        ProjectState saved = store.saveProject(state);
        projectAccess.mirrorToCloud(saved, null);

        Map<String, Object> out = new java.util.LinkedHashMap<>();
        out.put("project_id", projectId);
        out.put("vocal_ref", vocalRef);
        out.put("beat_ref", beatRef);
        out.put("method", method);
        out.put("duration_sec", durationSec);
        out.put("summary", "Đã tách 2 Stems (Vocal + Beat/Texture) bằng " + method + ".");
        out.put("project_state", saved);
        return out;
    }

    @PostMapping("/api/studio/synthesize-vocal")
    public Map<String, Object> synthesizeStudioVocal(
            @RequestBody(required = false) Map<String, Object> body,
            HttpServletRequest request
    ) {
        if (body == null) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Request body is required");
        }
        String projectId = requireValidProjectId(body.get("project_id") != null ? String.valueOf(body.get("project_id")) : null);
        String text = body.get("text") != null ? String.valueOf(body.get("text")).trim() : "";
        if (text.isBlank()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "text is required");
        }
        if (vocalSynthesisService == null) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Vocal synthesis service is unavailable.");
        }
        double startBar = body.get("start_bar") instanceof Number n ? n.doubleValue() : 1.0;
        if (!Double.isFinite(startBar)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "start_bar must be a finite number");
        }
        String voice = body.get("voice") instanceof String v ? v : null;
        String style = body.get("style") instanceof String s ? s : null;

        ProjectState state = loadProjectState(projectId, null);
        projectAccess.requireWriteAccess(state, "Cannot synthesize vocals onto another creator's private project.");
        if (quotaService != null) {
            quotaService.consumeGenerateQuota(AuthContextHolder.get(), AuthContextHolder.getActorQuotaKey());
        }
        LlmContextHolder.set(LlmContextHolder.extractFromRequest(request));
        try {
            byte[] preMutationSnapshot = objectMapper.writeValueAsBytes(state);
            AudioClip clip = vocalSynthesisService.synthesizeSingleSectionClip(state, text, startBar, voice, style);
            if (quotaService != null && clip != null && clip.getSource() != null && clip.getSource().startsWith("mem://")) {
                store.getAudioBytes(clip.getSource()).ifPresent(bytes ->
                        quotaService.addStorageBytes(AuthContextHolder.getActorQuotaKey(), bytes.length));
            }
            ProjectState undoSnapshot = objectMapper.readValue(preMutationSnapshot, ProjectState.class);
            store.pushUndo(projectId, undoSnapshot);
            state.setVersion(state.getVersion() + 1);
            ProjectState saved = store.saveProject(state);
            projectAccess.mirrorToCloud(saved, null);

            Map<String, Object> out = new java.util.LinkedHashMap<>();
            out.put("clip", clip);
            out.put("audio_ref", clip.getSource());
            out.put("duration_sec", clip.getTrimEndSec());
            out.put("project_state", saved);
            return out;
        } catch (ResponseStatusException rse) {
            throw rse;
        } catch (IllegalArgumentException ex) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, ex.getMessage());
        } catch (IllegalStateException ex) {
            String msg = ex.getMessage() != null ? ex.getMessage() : "";
            boolean missingKey = msg.contains("GEMINI_API_KEY") || msg.toLowerCase(java.util.Locale.ROOT).contains("not configured");
            throw new ResponseStatusException(missingKey ? HttpStatus.BAD_REQUEST : HttpStatus.BAD_GATEWAY, msg);
        } catch (Exception ex) {
            throw new ResponseStatusException(HttpStatus.BAD_GATEWAY,
                    ex.getMessage() != null ? ex.getMessage() : "Gemini vocal synthesis failed.");
        } finally {
            LlmContextHolder.clear();
        }
    }

    @PostMapping("/api/studio/midi-transform")
    public Map<String, Object> transformMidiTrack(@RequestBody(required = false) Map<String, Object> req) {
        if (req == null) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Request body is required");
        }
        String projectId = requireValidProjectId(req.get("project_id") != null ? String.valueOf(req.get("project_id")) : null);
        String trackId = req.get("track_id") != null ? String.valueOf(req.get("track_id")).trim().toLowerCase(java.util.Locale.ROOT) : "harmony";
        String operation = req.get("operation") != null ? String.valueOf(req.get("operation")).trim().toLowerCase(java.util.Locale.ROOT) : "humanize";

        if ("drum_fill".equals(operation) && !"drums".equals(trackId)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Operation 'drum_fill' is only supported on the 'drums' track.");
        }
        if (("revoice".equals(operation) || "arpeggiate".equals(operation)) && "drums".equals(trackId)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Operation '" + operation + "' is not supported on the 'drums' track.");
        }

        Optional<ProjectState> existingOpt = projectAccess.findOrRehydrate(projectId);
        ProjectState state = existingOpt.orElseThrow(() -> new ResponseStatusException(
                HttpStatus.NOT_FOUND, "Project '" + projectId + "' not found."));
        projectAccess.requireWriteAccess(state, "Cannot modify another creator's project.");
        if (req.get("total_bars") != null) {
            double rawTotalBars = requireFiniteParam(req.get("total_bars"), "total_bars", 8.0);
            projectAccess.validateTotalBarsRange((int) Math.round(rawTotalBars), "total_bars");
        }
        projectAccess.validateBarBounds(state);

        TrackState track = state.getTracks() != null ? state.getTracks().get(trackId) : null;
        if (track == null || !"midi".equalsIgnoreCase(track.getType())) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Track '" + trackId + "' is not an editable MIDI track.");
        }
        if (track.isLocked()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Track '" + trackId + "' is locked.");
        }

        double swingPct = requireFiniteParam(req.get("swing_pct"), "swing_pct", "swing".equals(operation) ? 35.0 : 18.0);
        double timingMs = requireFiniteParam(req.get("timing_ms"), "timing_ms", 12.0);
        double velRangeRaw = requireFiniteParam(req.get("velocity_range"), "velocity_range", 8.0);
        int velJitter = Math.max(0, Math.min(28, (int) Math.round(velRangeRaw)));
        String arpPattern = req.get("arp_pattern") instanceof String s ? s : "up_down";
        String voicingStyle = req.get("voicing_style") instanceof String s ? s : "drop2";

        double rawBpm = state.getAnalysis() != null ? state.getAnalysis().getBpm() : 100.0;
        double bpm = (Double.isFinite(rawBpm) && rawBpm > 0.0) ? rawBpm : 100.0;
        double timingBeats = Math.max(0.0, (Math.max(0.0, timingMs) / 1000.0) * (bpm / 60.0));
        int beatsPerBar = com.aimusic.studio.agents.MusicTheory.beatsPerBarFromTs(
                state.getAnalysis() != null ? state.getAnalysis().getTimeSignature() : "4/4");
        int totalBars = state.getSongStructure() != null ? Math.max(1, state.getSongStructure().getTotalBars()) : 8;

        java.util.List<com.aimusic.studio.model.MidiNote> existingNotes = track.getNotes();
        java.util.List<com.aimusic.studio.model.MidiNote> nextNotes;
        String summary;
        switch (operation) {
            case "arpeggiate" -> {
                java.util.List<com.aimusic.studio.model.ChordEvent> chords = state.getSongStructure() != null
                        ? state.getSongStructure().getChords() : java.util.List.of();
                nextNotes = com.aimusic.studio.agents.MidiHumanizer.arpeggiateChords(chords, totalBars, beatsPerBar, arpPattern, 0.5);
                summary = "Đã tạo Arpeggio (" + arpPattern + ") cho track " + trackId + ".";
            }
            case "revoice" -> {
                nextNotes = com.aimusic.studio.agents.MidiHumanizer.revoiceChords(existingNotes, voicingStyle);
                summary = "Đã chuyển thế bấm hợp âm (" + voicingStyle + ") cho track " + trackId + ".";
            }
            case "drum_fill" -> {
                java.util.List<com.aimusic.studio.model.SongSection> secs = state.getSongStructure() != null
                        ? state.getSongStructure().getSections() : java.util.List.of();
                String genre = state.getConfig() != null ? state.getConfig().getGenre() : "Pop";
                nextNotes = com.aimusic.studio.agents.MidiHumanizer.addSectionTurnaroundFills(existingNotes, secs, beatsPerBar, genre);
                summary = "Đã thêm Drum Turnaround Fill chuyển đoạn cho track " + trackId + ".";
            }
            case "humanize", "swing" -> {
                long seed = System.currentTimeMillis() ^ trackId.hashCode();
                nextNotes = com.aimusic.studio.agents.MidiHumanizer.humanize(existingNotes, swingPct, timingBeats, velJitter, seed, beatsPerBar);
                summary = String.format(java.util.Locale.ROOT, "Đã Humanize & Swing %.0f%% cho track %s.", swingPct, trackId);
            }
            default -> throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Unsupported midi-transform operation: " + operation);
        }

        boolean emptyNoOp = ("humanize".equals(operation) || "swing".equals(operation) || "revoice".equals(operation))
                && (existingNotes == null || existingNotes.isEmpty());
        ProjectState saved = state;
        if (!emptyNoOp) {
            existingOpt.ifPresent(prev -> store.pushUndo(projectId, prev));
            track.setNotes(new java.util.ArrayList<>(nextNotes));
            state.setVersion(state.getVersion() + 1);
            saved = store.saveProject(state);
            projectAccess.mirrorToCloud(saved, null);
        }

        Map<String, Object> out = new java.util.LinkedHashMap<>();
        out.put("project_id", projectId);
        out.put("track_id", trackId);
        out.put("operation", operation);
        out.put("note_count", nextNotes.size());
        out.put("summary", summary);
        out.put("project_state", saved);
        return out;
    }

    private static String requireValidProjectId(String rawProjectId) {
        if (rawProjectId == null || rawProjectId.isBlank()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "project_id is required");
        }
        String trimmed = rawProjectId.trim();
        if (!PROJECT_ID_PATTERN.matcher(trimmed).matches()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid project_id format");
        }
        return trimmed;
    }

    private static double requireFiniteParam(Object raw, String field, double fallback) {
        if (raw == null) return fallback;
        if (!(raw instanceof Number num)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, field + " must be a number");
        }
        double val = num.doubleValue();
        if (!Double.isFinite(val)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, field + " must be a finite number");
        }
        return val;
    }

    private static String validateChatAudioMimeAndMagic(byte[] bytes, String rawContentType) {
        String normalizedMime = rawContentType != null ? rawContentType.split(";")[0].trim().toLowerCase(Locale.ROOT) : "";
        if (!normalizedMime.isEmpty() && !ALLOWED_CHAT_AUDIO_MIMES.contains(normalizedMime)) {
            throw new AudioValidationException("Unsupported chat audio MIME type: " + normalizedMime, HttpStatus.BAD_REQUEST);
        }
        if (bytes == null || bytes.length < 4) {
            throw new AudioValidationException("Invalid or truncated chat audio file.", HttpStatus.BAD_REQUEST);
        }
        String detectedMime = detectAudioMagicMime(bytes);
        if (detectedMime == null) {
            throw new AudioValidationException("Unrecognized audio file header.", HttpStatus.BAD_REQUEST);
        }
        if (normalizedMime.isEmpty() || "application/octet-stream".equals(normalizedMime)) {
            return detectedMime;
        }
        return normalizedMime;
    }

    private static String detectAudioMagicMime(byte[] b) {
        if (b.length >= 12 && b[0] == 'R' && b[1] == 'I' && b[2] == 'F' && b[3] == 'F'
                && b[8] == 'W' && b[9] == 'A' && b[10] == 'V' && b[11] == 'E') {
            return "audio/wav";
        }
        if ((b[0] == 'I' && b[1] == 'D' && b[2] == '3')
                || ((b[0] & 0xFF) == 0xFF && (b[1] & 0xE0) == 0xE0)) {
            return "audio/mpeg";
        }
        if (b[0] == 'f' && b[1] == 'L' && b[2] == 'a' && b[3] == 'C') {
            return "audio/flac";
        }
        if (b[0] == 'O' && b[1] == 'g' && b[2] == 'g' && b[3] == 'S') {
            return "audio/ogg";
        }
        if (b.length >= 8 && b[4] == 'f' && b[5] == 't' && b[6] == 'y' && b[7] == 'p') {
            return "audio/mp4";
        }
        if ((b[0] & 0xFF) == 0x1A && (b[1] & 0xFF) == 0x45 && (b[2] & 0xFF) == 0xDF && (b[3] & 0xFF) == 0xA3) {
            return "audio/webm";
        }
        return null;
    }

    private String preferredVocalSourceSlot(ProjectState state) {
        AudioAssets assets = state.getAudioAssets();
        boolean autotuneEnabled = state.getAutotuneSettings() == null || state.getAutotuneSettings().isEnabled();
        if (assets != null) {
            if (autotuneEnabled && assets.getTunedVocalRef() != null && !assets.getTunedVocalRef().isBlank()) {
                return "tuned_vocal_ref";
            }
            if (assets.getDryDenoisedRef() != null && !assets.getDryDenoisedRef().isBlank()) return "dry_denoised_ref";
        }
        return "raw_input_ref";
    }

    private byte[] resolveClipOwnBytes(ProjectState state, AudioClip clip, byte[] defaultVocalBytes) {
        String src = clip.getSource() != null ? clip.getSource().trim() : "";
        boolean isStandardVocalSlot = src.isEmpty()
                || "raw_input_ref".equals(src)
                || "dry_denoised_ref".equals(src)
                || "tuned_vocal_ref".equals(src);
        boolean isOverdubClip = clip.getId() != null && clip.getId().startsWith("clip_overdub_");
        if (isStandardVocalSlot) {
            if (isOverdubClip) {
                return null;
            }
            byte[] resolved = resolveVocalBytes(state, src);
            return resolved != null ? resolved : defaultVocalBytes;
        }
        // Custom clip refs (e.g. mem://clips/... or idb://overdub/...) must resolve only their own stored bytes.
        return store.getAudioBytes(src).orElse(null);
    }

    private byte[] resolveVocalBytes(ProjectState state, String clipSource) {
        AudioAssets assets = state.getAudioAssets();
        boolean autotuneEnabled = state.getAutotuneSettings() == null || state.getAutotuneSettings().isEnabled();
        if (clipSource != null && !clipSource.isBlank()) {
            String src = clipSource.trim();
            if ("tuned_vocal_ref".equals(src) && assets != null && autotuneEnabled && assets.getTunedVocalRef() != null) {
                Optional<byte[]> b = store.getAudioBytes(assets.getTunedVocalRef());
                if (b.isPresent()) return b.get();
            } else if ("dry_denoised_ref".equals(src) && assets != null && assets.getDryDenoisedRef() != null) {
                Optional<byte[]> b = store.getAudioBytes(assets.getDryDenoisedRef());
                if (b.isPresent()) return b.get();
            } else if ("raw_input_ref".equals(src) && assets != null && assets.getRawInputRef() != null) {
                Optional<byte[]> b = store.getAudioBytes(assets.getRawInputRef());
                if (b.isPresent()) return b.get();
            } else if (!"tuned_vocal_ref".equals(src)) {
                Optional<byte[]> b = store.getAudioBytes(src);
                if (b.isPresent()) return b.get();
            }
        }
        if (assets != null) {
            String tuned = autotuneEnabled ? assets.getTunedVocalRef() : null;
            for (String ref : new String[]{tuned, assets.getDryDenoisedRef(), assets.getRawInputRef()}) {
                if (ref != null && !ref.isBlank()) {
                    Optional<byte[]> b = store.getAudioBytes(ref);
                    if (b.isPresent()) return b.get();
                }
            }
        }
        return null;
    }

    private ProjectState loadProjectState(String projectId, ProjectState inlineState) {
        Optional<ProjectState> existing = projectAccess.findOrRehydrate(projectId);
        existing.ifPresent(prev -> projectAccess.requireReadAccess(prev,
                "Cannot inspect or process another creator's private cloud project."));
        if (inlineState != null) {
            inlineState.setProjectId(projectId);
            projectAccess.requireProjectAudioRefsAccess(inlineState, projectId);
            projectAccess.bindOwnerOnSave(inlineState, existing);
            return inlineState;
        }
        ProjectState resolved = existing.orElseGet(() -> {
            ProjectState created = ProjectState.createDefault(projectId, "Untitled Project");
            projectAccess.bindOwnerOnSave(created, Optional.empty());
            return created;
        });
        projectAccess.requireProjectAudioRefsAccess(resolved, projectId);
        return resolved;
    }
}
