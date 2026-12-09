package com.aimusic.studio.agents;

import com.aimusic.studio.audio.JavaAudioFallbackService;
import com.aimusic.studio.model.AutotuneSettings;
import com.aimusic.studio.model.ChordEvent;
import com.aimusic.studio.model.LyricLine;
import com.aimusic.studio.model.ProjectAnalysis;
import com.aimusic.studio.model.ProjectConfig;
import com.aimusic.studio.model.ProjectLyrics;
import com.aimusic.studio.model.ProjectState;
import com.aimusic.studio.model.SongSection;
import com.aimusic.studio.model.SongStructure;
import com.aimusic.studio.model.TrackState;
import com.aimusic.studio.model.dto.CoachChatResponse;
import com.aimusic.studio.model.dto.CoachSuggestedAction;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.regex.Pattern;

@Service
public class CoachLyricistAgent {

    private static final Pattern PHO_WORD_PATTERN = Pattern.compile("\\bpho\\b");
    private static final Pattern MUDDY_U_PATTERN = Pattern.compile("\\bu\\b");

    private final LlmAdapter llm;
    private final JavaAudioFallbackService audioFallback;

    public CoachLyricistAgent(LlmAdapter llm) {
        this(llm, null);
    }

    @Autowired
    public CoachLyricistAgent(LlmAdapter llm, JavaAudioFallbackService audioFallback) {
        this.llm = llm;
        this.audioFallback = audioFallback;
    }

    public ProjectLyrics suggestLyrics(ProjectState projectState, String language, String topic, String section) {
        SongStructure structure = projectState.getSongStructure() != null ? projectState.getSongStructure() : new SongStructure();
        ProjectAnalysis analysis = projectState.getAnalysis() != null ? projectState.getAnalysis() : new ProjectAnalysis();
        ProjectConfig cfg = projectState.getConfig() != null ? projectState.getConfig() : new ProjectConfig();

        List<SongSection> sections = structure.getSections() != null && !structure.getSections().isEmpty()
                ? new ArrayList<>(structure.getSections())
                : List.of(new SongSection("Main", 1, Math.max(1, structure.getTotalBars()), 0.7, true));

        if (section != null && !section.isBlank()) {
            List<SongSection> filtered = sections.stream()
                    .filter(s -> s != null && s.getName() != null && s.getName().equalsIgnoreCase(section.trim()))
                    .toList();
            if (!filtered.isEmpty()) {
                sections = filtered;
            }
        }

        String lang = (language != null && !language.isBlank()) ? language : "vi";
        String effectiveTopic = (topic != null && !topic.isBlank()) ? topic : cfg.getMood();

        int rawNoteCount = analysis.getRawMelodyMidi() != null
                ? (int) analysis.getRawMelodyMidi().stream().filter(Objects::nonNull).count() : 0;
        int totalStructBars = Math.max(1, structure.getTotalBars());
        double notesPerBar = rawNoteCount > 0
                ? (double) rawNoteCount / Math.max(1, analysis.getBars() > 0 ? analysis.getBars() : totalStructBars)
                : 3.5;
        int targetSyllablesPerLine = Math.max(6, Math.min(16, (int) Math.round(notesPerBar * 2.2)));

        String sectionSummary = sections.stream()
                .filter(Objects::nonNull)
                .map(s -> s.getName() + " (bars " + s.getStartBar() + "-" + (s.getStartBar() + s.getBars() - 1) + ")")
                .toList()
                .toString();
        String prompt = String.format(Locale.ROOT,
                "Write song lyrics in language='%s' about topic='%s' for %s (%.1f BPM, %s %s, ~%d syllables per line to match melody density) matching sections: %s. Use song-absolute bar numbers within each section's [start-end] range. Return JSON: {\"lines\": [{\"section\": str, \"bar\": int, \"text\": str}]}.",
                lang, effectiveTopic, cfg.getGenre(), analysis.getBpm(),
                analysis.getDetectedKey(), analysis.getDetectedScale(),
                targetSyllablesPerLine,
                sectionSummary);

        LlmAdapter.LlmResponse resp = llm.generateJson(
                prompt,
                "You are a bilingual Vietnamese/English songwriter. Match section rhythm.",
                "lyricist",
                null
        );

        if (!resp.isMock() && resp.data() != null && resp.data().get("lines") instanceof List<?> rawLines) {
            List<LyricLine> parsed = new ArrayList<>();
            SongSection primaryTarget = sections.get(0);
            for (Object item : rawLines) {
                if (item instanceof Map<?, ?> map) {
                    Object txtObj = map.get("text");
                    if (txtObj != null && !txtObj.toString().isBlank()) {
                        String secName = map.get("section") != null ? map.get("section").toString()
                                : (primaryTarget.getName() != null ? primaryTarget.getName() : "Main");
                        SongSection matchedSec = sections.stream()
                                .filter(s -> s != null && s.getName() != null && s.getName().equalsIgnoreCase(secName.trim()))
                                .findFirst()
                                .orElse(primaryTarget);
                        int rawBar = 1;
                        if (map.get("bar") instanceof Number num) rawBar = num.intValue();
                        int startB = Math.max(1, matchedSec.getStartBar());
                        int endB = Math.max(startB, startB + Math.max(1, matchedSec.getBars()) - 1);
                        int absBar = (rawBar >= startB && rawBar <= endB)
                                ? rawBar
                                : Math.min(endB, startB + Math.max(0, rawBar - 1));
                        parsed.add(new LyricLine(matchedSec.getName(), absBar, txtObj.toString()));
                    }
                }
            }
            if (!parsed.isEmpty()) {
                return new ProjectLyrics(lang, parsed);
            }
        }

        return new ProjectLyrics(lang, fallbackLyrics(sections, lang, effectiveTopic));
    }

    private List<LyricLine> fallbackLyrics(List<SongSection> sections, String language, String topic) {
        String lang = language.toLowerCase(Locale.ROOT);
        String topicPhrase = (topic != null && !topic.isBlank()) ? topic.trim() : (lang.startsWith("vi") ? "ký ức" : "memories");
        List<LyricLine> lines = new ArrayList<>();

        for (SongSection sec : sections) {
            if (sec == null) continue;
            String secName = sec.getName() != null ? sec.getName() : "Section";
            String lower = secName.toLowerCase(Locale.ROOT);
            if (lower.contains("intro") || lower.contains("outro")) continue;

            boolean isChorus = lower.contains("chorus");
            String text;
            if (lang.startsWith("en")) {
                text = isChorus
                        ? "Holding onto " + topicPhrase + " as the chorus rises high"
                        : "Walking through the quiet night with " + topicPhrase + " on my mind";
            } else if ("bilingual".equals(lang)) {
                text = isChorus
                        ? "Giữ mãi " + topicPhrase + " in the light tonight"
                        : "Từng nhịp bước nhẹ qua đêm, " + topicPhrase + " stays alive";
            } else {
                text = isChorus
                        ? "Vang mãi trong tim giai điệu " + topicPhrase + " chẳng phai"
                        : "Lặng nghe nhịp thở đêm nay gợi nhớ về " + topicPhrase;
            }

            lines.add(new LyricLine(secName, sec.getStartBar(), text));
            if (sec.getBars() >= 8) {
                lines.add(new LyricLine(secName, sec.getStartBar() + 4,
                        text + (lang.startsWith("vi") ? " (hòa âm cao trào)" : " (lift)")));
            }
        }

        if (lines.isEmpty()) {
            SongSection first = sections.get(0);
            lines.add(new LyricLine(first.getName(), Math.max(1, first.getStartBar()), "Giai điệu " + topicPhrase));
        }
        return lines;
    }

    public CoachChatResponse chatCoach(ProjectState projectState, String message, List<Map<String, Object>> history) {
        return chatCoach(projectState, message, history, "producer", "", null, null, null);
    }

    public CoachChatResponse chatCoach(ProjectState projectState, String message, List<Map<String, Object>> history, String rawMode) {
        return chatCoach(projectState, message, history, rawMode, "", null, null, null);
    }

    public CoachChatResponse chatCoach(
            ProjectState projectState,
            String message,
            List<Map<String, Object>> history,
            String rawMode,
            String route,
            Map<String, Object> extraContext,
            byte[] attachedAudio,
            String audioMime
    ) {
        String mode = normalizeCoachMode(rawMode);
        String safeRoute = route != null ? route : "";
        ProjectAnalysis analysis = projectState.getAnalysis() != null ? projectState.getAnalysis() : new ProjectAnalysis();
        ProjectConfig cfg = projectState.getConfig() != null ? projectState.getConfig() : new ProjectConfig();
        SongStructure structure = projectState.getSongStructure() != null ? projectState.getSongStructure() : new SongStructure();
        List<ChordEvent> chords = structure.getChords() != null ? structure.getChords() : List.of();
        List<String> chordSyms = chords.stream()
                .filter(Objects::nonNull)
                .limit(8)
                .map(ChordEvent::getSymbol)
                .filter(Objects::nonNull)
                .toList();
        List<SongSection> sections = structure.getSections() != null ? structure.getSections() : List.of();
        List<LyricLine> lyricLines = projectState.getLyrics() != null && projectState.getLyrics().getLines() != null
                ? projectState.getLyrics().getLines() : List.of();

        String trackSnapshot = summarizeTracks(projectState.getTracks());
        String sectionSnapshot = sections.stream()
                .filter(Objects::nonNull)
                .map(s -> s.getName() + "(" + s.getBars() + "b," + Math.round(s.getEnergy() * 100) + "%)")
                .toList().toString();
        String lyricPreview = lyricLines.stream()
                .filter(Objects::nonNull)
                .limit(6)
                .map(l -> "[" + l.getSection() + " b" + l.getBar() + "] " + l.getText())
                .reduce((a, b) -> a + " | " + b)
                .orElse("Chưa có lời");

        String qaFeedback = projectState.getQaStatus() != null && projectState.getQaStatus().getFeedback() != null
                ? projectState.getQaStatus().getFeedback() : "";
        String playbookContext = DawPlaybook.retrieveContext(safeRoute, message, mode);
        CoachAudioInspector.AudioTelemetry audioTelemetry = CoachAudioInspector.inspect(attachedAudio, audioFallback);
        String diagnosticBrief = CoachMusicAdvisor.buildDiagnosticBrief(projectState, analysis, cfg, extraContext, audioTelemetry);
        List<String> diatonicSuggested = CoachMusicAdvisor.buildDiatonicProgression(
                analysis.getDetectedKey(), analysis.getDetectedScale(), cfg.getMood());

        StringBuilder extraSummary = new StringBuilder();
        if (extraContext != null && !extraContext.isEmpty()) {
            if (extraContext.get("studio_mode") != null) {
                extraSummary.append("UI=").append(extraContext.get("studio_mode")).append("; ");
            }
            if (extraContext.get("active_tab") != null) {
                extraSummary.append("Tab=").append(extraContext.get("active_tab")).append("; ");
            }
            if (extraContext.get("fit_check") instanceof Map<?, ?> fc) {
                extraSummary.append("LastFitCheck=").append(fc.get("timing_offset_ms"))
                        .append("ms (").append(fc.get("gain_suggestion")).append("); ");
            }
            if (extraContext.get("health_summary") != null) {
                extraSummary.append("Health=").append(extraContext.get("health_summary")).append("; ");
            }
        }

        double targetLufs = projectState.getMastering() != null ? projectState.getMastering().getTargetLufs() : -14.0;
        String contextSummary = String.format(Locale.ROOT,
                "Route='%s' | Title='%s' | BPM=%.1f (%s) | Key=%s %s | Mode=%s/%s | Genre=%s | Mood=%s | MasterLUFS=%.1f | Sections=%s | Chords=%s (DiatonicSuggested=%s) | Tracks=[%s] | Lyrics(%d)=[%s] | Diagnostics=[%s] %s %s %s",
                safeRoute.isBlank() ? "/studio" : safeRoute,
                projectState.getTitle() != null ? projectState.getTitle() : "Untitled Session",
                analysis.getBpm(),
                analysis.getTimeSignature() != null ? analysis.getTimeSignature() : "4/4",
                analysis.getDetectedKey(), analysis.getDetectedScale(),
                cfg.getMelodyMode(), cfg.getOutputMode(), cfg.getGenre(), cfg.getMood(),
                targetLufs,
                sectionSnapshot, chordSyms, diatonicSuggested, trackSnapshot,
                lyricLines.size(), lyricPreview, diagnosticBrief,
                qaFeedback.isBlank() ? "" : "| QA=" + qaFeedback,
                extraSummary.length() > 0 ? "| Extra=" + extraSummary : "",
                audioTelemetry != null ? "| AudioTelemetry=" + audioTelemetry.summary() : "");

        List<LlmAdapter.ChatTurn> chatTurns = buildStructuredHistory(history);

        String roleGuidance = switch (mode) {
            case "arrangement" -> "Focus on key-matched chord progressions, song structure, dynamics energy, BPM/time signature, and MIDI tracks.";
            case "lyricist" -> "Focus on expressive Vietnamese/English songwriting, catchy chorus hooks, internal rhyme, syllable-to-melody alignment, and direct update_lyrics_lines tool calls.";
            case "mix" -> "Focus on 3-band EQ carving, Reverb/Delay send balance, Auto-Tune formant tuning, Overdub fit check, audio telemetry findings, and LUFS/-1.0 dBFS mastering.";
            default -> "Act as holistic AI Music Studio Copilot supporting creation, DAW navigation, checkpoints, sharing, songwriting, mixing, export, and troubleshooting.";
        };

        String systemPrompt = "You are an expert, insightful Vietnamese AI Music Studio Copilot (" + mode + "). "
                + roleGuidance + "\n"
                + "Rules:\n"
                + "1. Respond in clear, well-structured Vietnamese Markdown (headings ###, bullet points, bold emphasis, backticks for musical values/parameters) referencing concrete numbers from the Studio Snapshot.\n"
                + "2. NEVER give vague generic advice when specific telemetry/diagnostics are available; always explain WHY each edit helps.\n"
                + "3. You must NEVER mutate state silently; propose matching tool calls alongside your written explanation so the user can click to apply or undo.\n"
                + "App Playbook Reference:\n" + playbookContext;

        String prompt = "Live Studio Context:\n" + contextSummary + "\n\n"
                + "User message: " + message + "\n\n"
                + "Answer thoroughly yet concisely in Vietnamese Markdown, and invoke all helpful tool calls for concrete edits.";

        LlmAdapter.ToolLlmResponse toolResp = llm.generateAudioConversationWithTools(
                chatTurns, prompt, systemPrompt, attachedAudio, audioMime, TOOL_DECLARATIONS, "coach", null);

        List<CoachSuggestedAction> actions = new ArrayList<>();
        String reply = toolResp.text();
        if (!toolResp.isMock() && toolResp.toolCalls() != null) {
            for (LlmAdapter.ToolCall tc : toolResp.toolCalls()) {
                CoachSuggestedAction mapped = mapToolCallToAction(tc, actions.size() + 1);
                if (mapped != null) {
                    actions.add(mapped);
                }
            }
        }

        String rawMsg = message != null ? message : "";
        String lowerMsg = rawMsg.toLowerCase(Locale.ROOT);
        if (actions.isEmpty()) {
            buildHeuristicActions(actions, mode, rawMsg, lowerMsg, safeRoute, projectState, analysis, cfg, extraContext, audioTelemetry);
        }

        if (toolResp.isMock()) {
            reply = CoachMusicAdvisor.buildRichReply(
                    mode, rawMsg, safeRoute, projectState, analysis, cfg,
                    lyricLines.size(), chordSyms, projectState.getTracks(),
                    playbookContext, extraContext, audioTelemetry, actions);
        } else if (reply == null || reply.isBlank()) {
            reply = !actions.isEmpty()
                    ? CoachMusicAdvisor.synthesizeReplyForToolCalls(analysis, cfg, actions)
                    : CoachMusicAdvisor.buildRichReply(
                            mode, rawMsg, safeRoute, projectState, analysis, cfg,
                            lyricLines.size(), chordSyms, projectState.getTracks(),
                            playbookContext, extraContext, audioTelemetry, actions);
        }
        return new CoachChatResponse(reply, actions, toolResp.provider().value());
    }

    private static List<LlmAdapter.ChatTurn> buildStructuredHistory(List<Map<String, Object>> history) {
        List<LlmAdapter.ChatTurn> turns = new ArrayList<>();
        if (history == null || history.isEmpty()) {
            return turns;
        }
        int start = Math.max(0, history.size() - 10);
        // Exclude the final element if it duplicates the just-sent current user prompt
        int end = history.size();
        for (int i = start; i < end; i++) {
            Map<String, Object> turn = history.get(i);
            if (turn == null) continue;
            String role = turn.get("role") != null ? turn.get("role").toString() : "user";
            String content = turn.get("content") != null ? turn.get("content").toString().trim() : "";
            if (content.isBlank()) continue;
            if (i == end - 1 && "user".equalsIgnoreCase(role)) {
                continue;
            }
            if (content.length() > 600) {
                content = content.substring(0, 600) + "...";
            }
            turns.add(new LlmAdapter.ChatTurn(role, content));
        }
        return turns;
    }

    private static String summarizeTracks(Map<String, TrackState> tracks) {
        if (tracks == null || tracks.isEmpty()) return "none";
        List<String> parts = new ArrayList<>();
        for (Map.Entry<String, TrackState> entry : tracks.entrySet()) {
            TrackState t = entry.getValue();
            if (t == null) continue;
            String kind = "audio".equalsIgnoreCase(t.getType())
                    ? (t.getClips() != null ? t.getClips().size() + "clips" : "0clips")
                    : ((t.getInstrument() != null ? t.getInstrument() : "midi") + "/" + (t.getNotes() != null ? t.getNotes().size() + "n" : "0n"));
            parts.add(String.format(Locale.ROOT, "%s(%s,vol=%d%%,eq=%.0f/%.0f/%.0f,rev=%.2f%s)",
                    entry.getKey(), kind, Math.round(t.getVolume() * 100),
                    t.getLowDb(), t.getMidDb(), t.getHighDb(), t.getReverbSend(),
                    t.isMute() ? ",MUTE" : ""));
        }
        return String.join("; ", parts);
    }

    private static CoachSuggestedAction mapToolCallToAction(LlmAdapter.ToolCall tc, int idx) {
        if (tc == null || tc.name() == null || tc.name().isBlank()) return null;
        Map<String, Object> args = tc.arguments() != null ? tc.arguments() : Map.of();
        String label = args.get("label") != null && !args.get("label").toString().isBlank()
                ? args.get("label").toString()
                : defaultLabelForTool(tc.name(), args);
        return new CoachSuggestedAction("ai_tool_" + idx + "_" + tc.name(), label, tc.name(), args);
    }

    private static String defaultLabelForTool(String name, Map<String, Object> args) {
        return switch (name) {
            case "set_track_mix" -> "Chỉnh Mix/EQ track " + (args.getOrDefault("track_id", "vocal"));
            case "manage_track" -> "Quản lý track " + (args.getOrDefault("track_id", "texture"));
            case "apply_drum_groove" -> "Đổi điệu trống " + String.valueOf(args.getOrDefault("style", "pop")).toUpperCase(Locale.ROOT);
            case "edit_structure_and_dynamics" -> "Cập nhật Cấu trúc & Dynamics";
            case "update_lyrics_lines" -> "Áp dụng chỉnh sửa lời bài hát";
            case "suggest_lyrics" -> "AI Gợi ý lời bài hát";
            case "rearrange_chords" -> "Đổi vòng hợp âm & Đồng bộ đệm";
            case "apply_autotune" -> "Áp dụng Auto-Tune (" + args.getOrDefault("preset", "balanced") + ")";
            case "auto_mix" -> "Chạy AI Auto-Mix (-1.0 dBFS)";
            case "auto_trim_vocal" -> "Chạy AI Auto-Trim Vocal";
            case "set_mastering" -> "Chỉnh Mastering (" + args.getOrDefault("target_lufs", "-14") + " LUFS)";
            case "regenerate_track" -> "Tạo lại track " + args.getOrDefault("target_track", "drums");
            case "regenerate_song" -> "Phối lại toàn bộ bài hát";
            case "transport_control" -> "Điều khiển phát/Lịch sử (" + args.getOrDefault("command", "play") + ")";
            case "navigate_tab" -> "Mở tab " + args.getOrDefault("tab", "mixer");
            case "navigate_route" -> "Chuyển sang trang " + args.getOrDefault("route", "/studio");
            case "switch_studio_mode" -> "Chuyển chế độ " + args.getOrDefault("studio_mode", "pro");
            case "create_template" -> "Tạo Project mẫu " + args.getOrDefault("genre", "Pop");
            case "export_project" -> "Xuất file " + String.valueOf(args.getOrDefault("format", "mp3")).toUpperCase(Locale.ROOT);
            case "separate_stems" -> "Tách Stem Vocal & Beat từ audio gốc";
            case "set_automation" -> "Vẽ Automation " + args.getOrDefault("parameter", "volume") + " track " + args.getOrDefault("track_id", "vocal");
            case "set_fx_rack" -> "Chỉnh FX Rack track " + args.getOrDefault("track_id", "vocal");
            case "save_checkpoint" -> "Lưu Version Checkpoint";
            case "humanize_track" -> "Humanize & Swing track " + args.getOrDefault("track_id", "harmony");
            case "transform_midi" -> "Biến tấu MIDI (" + args.getOrDefault("operation", "revoice") + ") trên " + args.getOrDefault("track_id", "harmony");
            case "open_publish_modal" -> "Mở bảng Publish Demo";
            case "open_collab_drawer" -> "Mở Phòng Cộng Tác Live";
            case "test_health" -> "Kiểm tra API Key & Hệ thống";
            case "clear_cache" -> "Dọn Cache hệ thống";
            case "update_config" -> "Cập nhật Cấu hình bài hát";
            default -> "Áp dụng cấu hình (" + name + ")";
        };
    }

    private static String normalizeCoachMode(String rawMode) {
        if (rawMode == null || rawMode.isBlank()) return "producer";
        return switch (rawMode.trim().toLowerCase(Locale.ROOT)) {
            case "arrangement", "harmony", "chords" -> "arrangement";
            case "lyricist", "lyrics" -> "lyricist";
            case "mix", "mastering", "autotune" -> "mix";
            default -> "producer";
        };
    }

    private static String detectTrackMention(String normMsg, String defaultTrack) {
        if (normMsg.contains("drum") || normMsg.contains("trong")) return "drums";
        if (normMsg.contains("bass") || normMsg.contains("tram")) return "bass";
        if (normMsg.contains("harmony") || normMsg.contains("hop am") || normMsg.contains("dem") || normMsg.contains("piano")) return "harmony";
        if (normMsg.contains("lead") || normMsg.contains("giai dieu") || normMsg.contains("flute")) return "lead";
        if (normMsg.contains("texture") || normMsg.contains("sample") || normMsg.contains("hieu ung")) return "texture";
        if (normMsg.contains("vocal") || normMsg.contains("giong") || normMsg.contains("hat")) return "vocal";
        return defaultTrack;
    }

    private static void appendProjectAuditRecommendations(
            List<CoachSuggestedAction> actions,
            String route,
            ProjectState projectState,
            ProjectAnalysis analysis,
            ProjectConfig cfg,
            Map<String, Object> extraContext
    ) {
        Map<String, TrackState> tracks = projectState.getTracks();
        TrackState vocal = tracks != null ? tracks.get("vocal") : null;
        TrackState harmony = tracks != null ? tracks.get("harmony") : null;
        TrackState lead = tracks != null ? tracks.get("lead") : null;
        boolean instrumental = CoachMusicAdvisor.isInstrumentalProject(projectState, cfg);
        List<LyricLine> lyrics = projectState.getLyrics() != null && projectState.getLyrics().getLines() != null
                ? projectState.getLyrics().getLines() : List.of();
        List<SongSection> sections = projectState.getSongStructure() != null && projectState.getSongStructure().getSections() != null
                ? projectState.getSongStructure().getSections() : List.of();
        AutotuneSettings tune = projectState.getAutotuneSettings();

        if (route.equals("/") || route.startsWith("/library")) {
            actions.add(new CoachSuggestedAction("audit_tpl_lofi", "Tạo & mở Studio (Lo-fi)", "create_template", Map.of("genre", "Lo-fi")));
            actions.add(new CoachSuggestedAction("audit_tpl_pop", "Tạo & mở Studio (Pop)", "create_template", Map.of("genre", "Pop")));
            actions.add(new CoachSuggestedAction("audit_go_create", "Vào trang Tạo Beat / Thu Mic (/create)", "navigate_route", Map.of("route", "/create")));
            actions.add(new CoachSuggestedAction("audit_go_settings", "Mở Cài đặt API Key (/settings)", "navigate_route", Map.of("route", "/settings")));
        }

        if (instrumental) {
            if (lead == null || lead.getNotes() == null || lead.getNotes().isEmpty()) {
                actions.add(new CoachSuggestedAction(
                        "audit_gen_lead",
                        "AI Tạo giai điệu Lead cho Beat",
                        "regenerate_track",
                        Map.of("target_track", "lead")
                ));
            } else if (lead.getReverbSend() <= 0.05) {
                actions.add(new CoachSuggestedAction(
                        "audit_lead_space",
                        "Thêm Reverb & Delay cho Lead",
                        "set_track_mix",
                        Map.of("track_id", "lead", "reverb_send", 0.24, "delay_send", 0.12)
                ));
            }
            if (harmony != null && harmony.getLowDb() >= 0.0) {
                actions.add(new CoachSuggestedAction(
                        "audit_carve_harmony",
                        "Cắt Low Harmony (-2.5 dB) làm sạch Kick & Bass",
                        "set_track_mix",
                        Map.of("track_id", "harmony", "low_db", -2.5)
                ));
            }
        } else {
            if (vocal == null || vocal.getReverbSend() <= 0.05) {
                actions.add(new CoachSuggestedAction(
                        "audit_vocal_space",
                        "Thêm Reverb & Delay cho Vocal",
                        "set_track_mix",
                        Map.of("track_id", "vocal", "reverb_send", 0.28, "delay_send", 0.14)
                ));
            }
            if (harmony != null && harmony.getLowDb() >= 0.0) {
                actions.add(new CoachSuggestedAction(
                        "audit_carve_harmony",
                        "Cắt Low Harmony (-2.5 dB) làm thoáng Vocal",
                        "set_track_mix",
                        Map.of("track_id", "harmony", "low_db", -2.5)
                ));
            }
            if (tune == null || !tune.isEnabled() || "off".equalsIgnoreCase(tune.getPreset())) {
                actions.add(new CoachSuggestedAction(
                        "audit_autotune",
                        "Bật Auto-Tune mức Vừa (" + analysis.getDetectedKey() + " " + analysis.getDetectedScale() + ")",
                        "apply_autotune",
                        Map.of("preset", "balanced")
                ));
            }
            if (lyrics.isEmpty()) {
                actions.add(new CoachSuggestedAction(
                        "audit_lyrics",
                        "AI Sáng tác lời theo cấu trúc bài",
                        "suggest_lyrics",
                        Map.of("language", "vi", "section", "Chorus", "topic", cfg.getMood() != null ? cfg.getMood() : "Cảm xúc")
                ));
            }
        }
        boolean hasBridge = sections.stream().anyMatch(s -> s != null && s.getName() != null && s.getName().toLowerCase(Locale.ROOT).contains("bridge"));
        if (!hasBridge) {
            actions.add(new CoachSuggestedAction(
                    "audit_add_bridge",
                    "Thêm đoạn Bridge (4 ô nhịp)",
                    "edit_structure_and_dynamics",
                    Map.of("add_section_name", "Bridge", "section_bars", 4, "section_energy", 0.85)
            ));
        }
        boolean lowChorus = sections.stream().anyMatch(s -> {
            if (s == null) return false;
            String n = s.getName() != null ? s.getName().toLowerCase(Locale.ROOT) : "";
            return n.contains("chorus") && !n.contains("pre-chorus") && !n.contains("pre chorus") && s.getEnergy() < 0.90;
        });
        if (lowChorus) {
            actions.add(new CoachSuggestedAction(
                    "audit_boost_chorus",
                    "Đẩy Dynamics Chorus lên 95%",
                    "edit_structure_and_dynamics",
                    Map.of("target_section", "Chorus", "section_energy", 0.95)
            ));
        }
        if (!instrumental && extraContext != null && extraContext.get("fit_check") != null) {
            actions.add(new CoachSuggestedAction("audit_auto_trim", "Chạy AI Auto-Trim Vocal", "auto_trim_vocal", Map.of()));
        }
        actions.add(new CoachSuggestedAction("audit_auto_mix", "Chạy AI Auto-Mix (-1.0 dBFS)", "auto_mix", Map.of()));
        actions.add(new CoachSuggestedAction(
                instrumental ? "audit_export_wav" : "audit_export_mp3",
                instrumental ? "Xuất WAV Master (44.1kHz)" : "Xuất MP3 320kbps",
                "export_project",
                Map.of("format", instrumental ? "wav" : "mp3", "bitrate", "320k")
        ));
    }

    private static void buildHeuristicActions(
            List<CoachSuggestedAction> actions,
            String mode,
            String rawMsg,
            String lowerMsg,
            String route,
            ProjectState projectState,
            ProjectAnalysis analysis,
            ProjectConfig cfg,
            Map<String, Object> extraContext,
            CoachAudioInspector.AudioTelemetry audioTelemetry
    ) {
        String normMsg = CoachMusicAdvisor.normText(lowerMsg);
        boolean instrumental = CoachMusicAdvisor.isInstrumentalProject(projectState, cfg);
        boolean mentionsVocalExplicitly = normMsg.contains("vocal") || normMsg.contains("giong") || normMsg.contains("hat");
        boolean onHomeOrLibrary = route.equals("/") || route.startsWith("/library");
        boolean broadAudit = CoachMusicAdvisor.isBroadAuditPrompt(normMsg);

        if (onHomeOrLibrary && (normMsg.contains("tao") || normMsg.contains("beat") || normMsg.contains("mau") || normMsg.contains("lo-fi") || normMsg.contains("trap") || normMsg.contains("pop") || normMsg.contains("ballad") || normMsg.contains("edm"))) {
            String tplGenre = normMsg.contains("trap") ? "Hip-hop"
                    : normMsg.contains("lo-fi") || normMsg.contains("lofi") ? "Lo-fi"
                    : normMsg.contains("ballad") ? "Ballad"
                    : normMsg.contains("edm") || normMsg.contains("house") ? "EDM" : "Pop";
            actions.add(new CoachSuggestedAction(
                    "create_starter_" + tplGenre.toLowerCase(Locale.ROOT),
                    "Tạo & mở Studio (" + tplGenre + ")",
                    "create_template",
                    Map.of("genre", tplGenre)
            ));
        }

        // Exact numeric & natural-language entities (BPM, Key/Scale, LUFS, Title, Custom Chords, Track %/dB, Lyrics draft, Phase 9/10)
        CoachMusicAdvisor.appendSmartEntityActions(actions, rawMsg, normMsg, mode, projectState, analysis, cfg);

        if (audioTelemetry != null) {
            if (audioTelemetry.clipping()) {
                actions.add(new CoachSuggestedAction(
                        "tame_vocal_clipping",
                        "Giảm Gain Vocal & Chống vỡ tiếng",
                        "set_track_mix",
                        Map.of("track_id", "vocal", "volume", 0.78, "high_db", -1.5)
                ));
            } else if (audioTelemetry.tooQuiet()) {
                actions.add(new CoachSuggestedAction(
                        "boost_vocal_gain",
                        "Tăng âm lượng Vocal & Clear hơn",
                        "set_track_mix",
                        Map.of("track_id", "vocal", "volume", 1.08, "mid_db", 2.0)
                ));
            }
            actions.add(new CoachSuggestedAction("trim_after_listen", "Chạy AI Auto-Trim Vocal", "auto_trim_vocal", Map.of()));
            actions.add(new CoachSuggestedAction("tune_after_listen", "Bật Auto-Tune mức Vừa", "apply_autotune", Map.of("preset", "balanced")));
        }

        // Route & Studio Mode Navigation
        if (normMsg.contains("settings") || normMsg.contains("cai dat") || normMsg.contains("nhap key")) {
            actions.add(new CoachSuggestedAction("nav_settings", "Mở Cài đặt API & Engine (/settings)", "navigate_route", Map.of("route", "/settings")));
        } else if (normMsg.contains("thu vien") || normMsg.contains("library") || normMsg.contains("danh sach bai")) {
            actions.add(new CoachSuggestedAction("nav_library", "Mở Kho Session (/library)", "navigate_route", Map.of("route", "/library")));
        } else if (normMsg.contains("trang tao") || normMsg.contains("thu mic") || normMsg.contains("upload file") || normMsg.contains("/create")) {
            actions.add(new CoachSuggestedAction("nav_create", "Mở AI Generator Wizard (/create)", "navigate_route", Map.of("route", "/create")));
        } else if (normMsg.contains("trang chu") || normMsg.contains("home")) {
            actions.add(new CoachSuggestedAction("nav_home", "Về Trang chủ (/)", "navigate_route", Map.of("route", "/")));
        } else if (normMsg.contains("mo studio") || normMsg.contains("vao studio") || normMsg.contains("phong thu")) {
            actions.add(new CoachSuggestedAction("nav_studio", "Mở Phòng thu DAW (/studio)", "navigate_route", Map.of("route", "/studio")));
        }

        if (normMsg.contains("quick") || normMsg.contains("che do nhanh") || normMsg.contains("che do gon")) {
            actions.add(new CoachSuggestedAction("mode_quick", "Chuyển sang Chế độ Quick", "switch_studio_mode", Map.of("studio_mode", "quick")));
        } else if (normMsg.contains("pro daw") || normMsg.contains("che do pro") || normMsg.contains("chuyen nghiep")) {
            actions.add(new CoachSuggestedAction("mode_pro", "Chuyển sang Chế độ Pro DAW", "switch_studio_mode", Map.of("studio_mode", "pro")));
        }

        // Transport, Loop, Metronome, Undo/Redo
        if (normMsg.contains("phat nhac") || normMsg.contains("nghe thu") || normMsg.equals("play") || normMsg.contains("bat nhac")) {
            actions.add(new CoachSuggestedAction("transport_play", "Phát nhạc ngay (Play)", "transport_control", Map.of("command", "play")));
        } else if (normMsg.contains("dung nhac") || normMsg.contains("tam dung") || normMsg.contains("stop")) {
            actions.add(new CoachSuggestedAction("transport_stop", "Dừng phát nhạc (Stop)", "transport_control", Map.of("command", "stop")));
        }
        if (normMsg.contains("vong lap") || normMsg.contains("loop")) {
            actions.add(new CoachSuggestedAction("transport_loop", "Bật/Tắt Lặp (Loop)", "transport_control", Map.of("command", "loop")));
        }
        if (normMsg.contains("metronome") || normMsg.contains("may dem nhip")) {
            actions.add(new CoachSuggestedAction("transport_metro", "Bật/Tắt Metronome", "transport_control", Map.of("command", "metronome")));
        }
        if (normMsg.contains("hoan tac") || normMsg.contains("undo") || normMsg.contains("quay lai buoc")) {
            actions.add(new CoachSuggestedAction("transport_undo", "Hoàn tác thao tác gần nhất (Undo)", "transport_control", Map.of("command", "undo")));
        } else if (normMsg.contains("redo") || normMsg.contains("lam lai")) {
            actions.add(new CoachSuggestedAction("transport_redo", "Làm lại (Redo)", "transport_control", Map.of("command", "redo")));
        }

        // Track Mix, EQ, Mute/Solo, Lock, Manage Track, Instruments, Grooves
        if (normMsg.contains("tat tieng") || (normMsg.contains("mute") && !normMsg.contains("bo mute") && !normMsg.contains("unmute"))) {
            String t = detectTrackMention(normMsg, "drums");
            actions.add(new CoachSuggestedAction("mute_" + t, "Tắt tiếng track " + t.toUpperCase(Locale.ROOT), "set_track_mix", Map.of("track_id", t, "mute", true)));
        } else if (normMsg.contains("solo") && !normMsg.contains("bo solo") && !normMsg.contains("tat solo") && !normMsg.contains("unsolo")) {
            String t = detectTrackMention(normMsg, "vocal");
            actions.add(new CoachSuggestedAction("solo_" + t, "Solo chỉ nghe track " + t.toUpperCase(Locale.ROOT), "set_track_mix", Map.of("track_id", t, "solo", true)));
        }
        if (normMsg.contains("khoa track") || normMsg.contains("giu nguyen track") || normMsg.contains("lock")) {
            String t = detectTrackMention(normMsg, "vocal");
            actions.add(new CoachSuggestedAction("lock_" + t, "Khóa/Mở khóa track " + t.toUpperCase(Locale.ROOT), "manage_track", Map.of("operation", "toggle_lock", "track_id", t)));
        }
        if (normMsg.contains("them track") || normMsg.contains("them texture") || normMsg.contains("them kenh")) {
            actions.add(new CoachSuggestedAction("add_texture_track", "Thêm track Texture mới", "manage_track", Map.of("operation", "add", "track_id", "texture")));
        }
        if (normMsg.contains("doi tieng") || normMsg.contains("nhac cu") || normMsg.contains("flute") || normMsg.contains("warm pad") || normMsg.contains("guitar") || normMsg.contains("808") || normMsg.contains("synth bass")) {
            if (normMsg.contains("flute") || normMsg.contains("sao")) {
                actions.add(new CoachSuggestedAction("inst_flute", "Đổi Lead sang Sáo (Flute)", "manage_track", Map.of("operation", "set_instrument", "track_id", "lead", "instrument", "flute")));
            } else if (normMsg.contains("warm pad") || normMsg.contains("pad") || normMsg.contains("string")) {
                actions.add(new CoachSuggestedAction("inst_pad", "Đổi Harmony sang Warm Pad", "manage_track", Map.of("operation", "set_instrument", "track_id", "harmony", "instrument", "warm_pad")));
            } else if (normMsg.contains("synth bass") || normMsg.contains("808")) {
                actions.add(new CoachSuggestedAction("inst_808", "Đổi Bass sang Synth Bass", "manage_track", Map.of("operation", "set_instrument", "track_id", "bass", "instrument", "synth_bass")));
            } else {
                actions.add(new CoachSuggestedAction("inst_guitar", "Đổi Harmony sang Guitar Acoustic", "manage_track", Map.of("operation", "set_instrument", "track_id", "harmony", "instrument", "acoustic_guitar")));
            }
        }
        if (normMsg.contains("dieu trong") || normMsg.contains("groove") || (normMsg.contains("trong") && (normMsg.contains("trap") || normMsg.contains("lofi") || normMsg.contains("lo-fi") || normMsg.contains("edm") || normMsg.contains("pop")))) {
            String g = normMsg.contains("trap") ? "trap" : (normMsg.contains("lofi") || normMsg.contains("lo-fi")) ? "lofi" : normMsg.contains("edm") ? "edm" : "pop";
            actions.add(new CoachSuggestedAction("groove_" + g, "Nạp điệu trống " + g.toUpperCase(Locale.ROOT), "apply_drum_groove", Map.of("style", g)));
        }

        if (normMsg.contains("choi") || normMsg.contains("gat") || normMsg.contains("sibilan") || normMsg.contains("bright")) {
            actions.add(new CoachSuggestedAction(
                    "soften_vocal_high",
                    "Giảm High Vocal (-2.5 dB)",
                    "set_track_mix",
                    Map.of("track_id", "vocal", "high_db", -2.5)
            ));
        }
        if (normMsg.contains("kho") || normMsg.contains("reverb") || normMsg.contains("vang") || normMsg.contains("rong") || normMsg.contains("delay")) {
            String targetReverbTrack = (instrumental && !mentionsVocalExplicitly) ? "lead" : "vocal";
            actions.add(new CoachSuggestedAction(
                    "add_" + targetReverbTrack + "_space",
                    instrumental && !mentionsVocalExplicitly
                            ? "Thêm Reverb & Delay cho Lead"
                            : "Thêm Hall Reverb & Delay nhẹ cho Vocal",
                    "set_track_mix",
                    Map.of("track_id", targetReverbTrack, "reverb_send", 0.28, "delay_send", 0.14)
            ));
        }
        if (normMsg.contains("bung") || MUDDY_U_PATTERN.matcher(normMsg).find() || normMsg.contains("duc") || normMsg.contains("muddy")) {
            actions.add(new CoachSuggestedAction(
                    "cut_harmony_low",
                    instrumental ? "Cắt Low Harmony (-2.5 dB) làm sạch Kick & Bass" : "Cắt Low Harmony (-2.5 dB) làm thoáng Vocal",
                    "set_track_mix",
                    Map.of("track_id", "harmony", "low_db", -2.5)
            ));
        }
        if (!instrumental && (normMsg.contains("trim") || normMsg.contains("khoang lang") || normMsg.contains("cat dau"))) {
            actions.add(new CoachSuggestedAction("run_auto_trim", "Chạy AI Auto-Trim Vocal", "auto_trim_vocal", Map.of()));
        }
        if ((normMsg.contains("master") || normMsg.contains("limiter") || normMsg.contains("lon tieng")) && !normMsg.contains("lufs")) {
            actions.add(new CoachSuggestedAction("boost_master_lufs", "Đặt Mastering -12 LUFS & Limiter -1.0 dBFS", "set_mastering", Map.of("auto_mix_enabled", true, "target_lufs", -12.0, "limiter_ceiling_db", -1.0)));
        }

        // Rhythm, Structure, Bridge, Dynamics & Full Regen
        if (normMsg.contains("6/8")) {
            actions.add(new CoachSuggestedAction("switch_68_meter", "Chuyển nhịp 6/8 & mở Step Sequencer", "edit_structure_and_dynamics", Map.of("time_signature", "6/8")));
        } else if (normMsg.contains("3/4") || normMsg.contains("waltz")) {
            actions.add(new CoachSuggestedAction("switch_34_meter", "Chuyển nhịp 3/4 & mở Step Sequencer", "edit_structure_and_dynamics", Map.of("time_signature", "3/4")));
        } else if (normMsg.contains("4/4")) {
            actions.add(new CoachSuggestedAction("switch_44_meter", "Chuyển về nhịp chuẩn 4/4", "edit_structure_and_dynamics", Map.of("time_signature", "4/4")));
        }
        if (normMsg.contains("xoa bridge") || normMsg.contains("bo bridge")) {
            actions.add(new CoachSuggestedAction("del_bridge_section", "Xóa đoạn Bridge", "edit_structure_and_dynamics", Map.of("delete_section_name", "Bridge")));
        } else if (normMsg.contains("bridge") || normMsg.contains("them doan")) {
            actions.add(new CoachSuggestedAction(
                    "add_bridge_section",
                    "Thêm đoạn Bridge (4 ô nhịp)",
                    "edit_structure_and_dynamics",
                    Map.of("add_section_name", "Bridge", "section_bars", 4, "section_energy", 0.85)
            ));
        }
        if (normMsg.contains("cao trao") || normMsg.contains("nang luong") || normMsg.contains("dynamics")) {
            actions.add(new CoachSuggestedAction(
                    "boost_chorus_dynamics",
                    "Đẩy năng lượng Chorus lên 95%",
                    "edit_structure_and_dynamics",
                    Map.of("target_section", "Chorus", "section_energy", 0.95)
            ));
        }
        if (normMsg.contains("phoi lai toan bai") || normMsg.contains("tao lai bai") || normMsg.contains("regenerate song")) {
            actions.add(new CoachSuggestedAction("regen_full_song", "Phối lại toàn bộ bài hát bằng Multi-Agent", "regenerate_song", Map.of()));
        }

        String exportScan = normMsg.replace("de xuat", "").replace("san xuat", "").replace("xuat ban", "");
        if (exportScan.contains("xuat") || normMsg.contains("tai file") || normMsg.contains("tai ve") || normMsg.contains("tai xuong")
                || normMsg.contains("export") || normMsg.contains("download") || normMsg.contains("mp3")
                || normMsg.contains("wav") || normMsg.contains("stems") || normMsg.contains("midi") || normMsg.contains("aimusic")) {
            String fmt = normMsg.contains("stems") ? "stems" : normMsg.contains("wav") ? "wav" : normMsg.contains("midi") ? "midi" : normMsg.contains("aimusic") ? "aimusic" : "mp3";
            actions.add(new CoachSuggestedAction(
                    "export_" + fmt,
                    "Xuất ngay file " + fmt.toUpperCase(Locale.ROOT),
                    "export_project",
                    Map.of("format", fmt, "bitrate", "320k")
            ));
        }

        if ("lyricist".equals(mode) || normMsg.contains("loi") || normMsg.contains("lyric") || normMsg.contains("viet")) {
            String topic = CoachMusicAdvisor.extractLyricTopic(rawMsg, cfg.getMood());
            actions.add(new CoachSuggestedAction(
                    "suggest_lyrics_topic",
                    "AI Gợi ý lời (" + topic + ")",
                    "suggest_lyrics",
                    Map.of("language", "vi", "section", "Chorus", "topic", topic)
            ));
        }
        if (normMsg.contains("chorus") || normMsg.contains("verse") || normMsg.contains("doan") || normMsg.contains("cau truc")) {
            actions.add(new CoachSuggestedAction(
                    "set_motif_chorus",
                    "Đặt mô-típ làm Chorus",
                    "update_config",
                    Map.of("motif_position", "chorus", "output_mode", "full_song")
            ));
        }
        if ("arrangement".equals(mode) || normMsg.contains("buon") || normMsg.contains("sad") || normMsg.contains("hop am") || normMsg.contains("chord")) {
            List<String> sadProg = CoachMusicAdvisor.buildDiatonicProgression(analysis.getDetectedKey(), analysis.getDetectedScale(), "buon");
            List<String> anthemProg = CoachMusicAdvisor.buildDiatonicProgression(analysis.getDetectedKey(), analysis.getDetectedScale(), cfg.getMood());
            actions.add(new CoachSuggestedAction(
                    "try_minor_rearrange",
                    "Đổi vòng cảm xúc (" + String.join(" - ", sadProg) + ")",
                    "rearrange_chords",
                    Map.of("suggestion", "Use expressive progression in " + analysis.getDetectedKey(), "chords", sadProg)
            ));
            actions.add(new CoachSuggestedAction(
                    "try_pop_rearrange",
                    "Đổi vòng chuẩn giọng " + analysis.getDetectedKey() + " (" + String.join(" - ", anthemProg) + ")",
                    "rearrange_chords",
                    Map.of("chords", anthemProg)
            ));
        }
        boolean mentionsPho = normMsg.contains("chinh pho") || normMsg.contains("lech pho")
                || (PHO_WORD_PATTERN.matcher(normMsg).find() && !lowerMsg.contains("phố"));
        if ((!instrumental || mentionsVocalExplicitly) && ("mix".equals(mode) || normMsg.contains("auto-tune") || normMsg.contains("autotune") || mentionsPho || normMsg.contains("cao do") || normMsg.contains("tune"))) {
            String tunePreset = normMsg.contains("hien dai") || normMsg.contains("robot") ? "modern"
                    : normMsg.contains("tu nhien") || normMsg.contains("nhe") ? "natural" : "balanced";
            actions.add(new CoachSuggestedAction(
                    "apply_" + tunePreset + "_tune",
                    "Bật Auto-Tune (" + tunePreset + ")",
                    "apply_autotune",
                    Map.of("preset", tunePreset)
            ));
        }
        if ("mix".equals(mode) || normMsg.contains("mix") || normMsg.contains("vo") || normMsg.contains("can bang") || normMsg.contains("nho") || normMsg.contains("eq")) {
            actions.add(new CoachSuggestedAction("run_auto_mix", "Chạy AI Auto-Mix (-1.0 dBFS)", "auto_mix", Map.of()));
            actions.add(new CoachSuggestedAction("open_mixer_tab", "Mở tab Console Mixer", "navigate_tab", Map.of("tab", "mixer")));
        }

        if (normMsg.contains("piano roll") || normMsg.contains("sua not")) {
            actions.add(new CoachSuggestedAction("open_piano_roll", "Mở tab Piano Roll", "navigate_tab", Map.of("tab", "piano_roll")));
        } else if (normMsg.contains("sequencer") || normMsg.contains("bang go trong")) {
            actions.add(new CoachSuggestedAction("open_seq_tab", "Mở tab Step Sequencer", "navigate_tab", Map.of("tab", "sequencer")));
        } else if (normMsg.contains("tab auto-tune") || normMsg.contains("tab tune")) {
            actions.add(new CoachSuggestedAction("open_tune_tab", "Mở tab Auto-Tune DSP", "navigate_tab", Map.of("tab", "autotune")));
        } else if (normMsg.contains("tab loi") || normMsg.contains("tab lyrics")) {
            actions.add(new CoachSuggestedAction("open_lyrics_tab", "Mở tab Lyrics & Karaoke", "navigate_tab", Map.of("tab", "lyrics")));
        }

        if (normMsg.contains("trong") || normMsg.contains("drum")) {
            actions.add(new CoachSuggestedAction("regen_drums", "Tạo lại track Drums", "regenerate_track", Map.of("target_track", "drums")));
        } else if (normMsg.contains("bass")) {
            actions.add(new CoachSuggestedAction("regen_bass", "Tạo lại track Bass", "regenerate_track", Map.of("target_track", "bass")));
        }
        if ((normMsg.contains("nhanh") || normMsg.contains("faster")) && actions.stream().noneMatch(a -> "update_config".equals(a.getAction()) && a.getPayload().containsKey("bpm"))) {
            actions.add(new CoachSuggestedAction("boost_bpm_8", "Tăng +8 BPM", "update_config", Map.of("bpm", Math.min(220.0, analysis.getBpm() + 8.0))));
        } else if ((normMsg.contains("cham") || normMsg.contains("slow")) && actions.stream().noneMatch(a -> "update_config".equals(a.getAction()) && a.getPayload().containsKey("bpm"))) {
            actions.add(new CoachSuggestedAction("slow_bpm_8", "Giảm -8 BPM", "update_config", Map.of("bpm", Math.max(40.0, analysis.getBpm() - 8.0))));
        }
        if (normMsg.contains("don cache") || normMsg.contains("xoa cache") || normMsg.contains("clear cache")) {
            actions.add(new CoachSuggestedAction("clear_be_cache", "Dọn Cache Backend Redis", "clear_cache", Map.of("scope", "backend")));
        }
        if (normMsg.contains("tach stem") || normMsg.contains("tach beat") || normMsg.contains("tach vocal") || normMsg.contains("separate stem")) {
            actions.add(new CoachSuggestedAction("sep_stems_act", "Tách Stem Vocal & Beat (HPSS)", "separate_stems", Map.of()));
        }
        if (normMsg.contains("automation") || normMsg.contains("fade out") || normMsg.contains("fade in") || normMsg.contains("quet filter") || normMsg.contains("loc tan") || normMsg.contains("cutoff")) {
            String autoParam = normMsg.contains("filter") || normMsg.contains("cutoff") || normMsg.contains("loc tan") ? "filter"
                    : normMsg.contains("pan") || normMsg.contains("trai phai") ? "pan"
                    : normMsg.contains("reverb") || normMsg.contains("vang") ? "reverb" : "volume";
            List<Map<String, Object>> pts = normMsg.contains("fade out")
                    ? List.of(Map.of("bar", 1, "value", 1.0), Map.of("bar", 5, "value", 0.9), Map.of("bar", 8, "value", 0.1))
                    : List.of(Map.of("bar", 1, "value", 0.45), Map.of("bar", 5, "value", 0.95), Map.of("bar", 8, "value", 0.8));
            actions.add(new CoachSuggestedAction(
                    "auto_curve_" + autoParam,
                    "Vẽ Automation Curve (" + autoParam + ")",
                    "set_automation",
                    Map.of("track_id", detectTrackMention(normMsg, "vocal"), "parameter", autoParam, "points", pts)
            ));
        }
        if (normMsg.contains("test api") || normMsg.contains("kiem tra he thong") || normMsg.contains("health") || normMsg.contains("api key")) {
            actions.add(new CoachSuggestedAction("run_llm_diag", "Kiểm tra API Key & Hệ thống", "test_health", Map.of()));
        }

        if (broadAudit || actions.isEmpty()) {
            appendProjectAuditRecommendations(actions, route, projectState, analysis, cfg, extraContext);
        }

        int cap = broadAudit ? 8 : 6;
        Map<String, CoachSuggestedAction> unique = new LinkedHashMap<>();
        for (CoachSuggestedAction a : actions) {
            unique.putIfAbsent(semanticActionKey(a), a);
            if (unique.size() >= cap) break;
        }
        actions.clear();
        actions.addAll(unique.values());
    }

    private static String semanticActionKey(CoachSuggestedAction a) {
        if (a == null) return "";
        String act = a.getAction() != null ? a.getAction() : "";
        Map<String, Object> p = a.getPayload();
        if ("set_track_mix".equals(act) && p != null) {
            String tid = String.valueOf(p.getOrDefault("track_id", ""));
            if (p.containsKey("reverb_send")) return "set_track_mix:" + tid + ":reverb";
            if (p.containsKey("low_db")) return "set_track_mix:" + tid + ":low_db";
            if (p.containsKey("mid_db")) return "set_track_mix:" + tid + ":mid_db";
            if (p.containsKey("high_db")) return "set_track_mix:" + tid + ":high_db";
            if (p.containsKey("volume")) return "set_track_mix:" + tid + ":volume";
            if (p.containsKey("mute")) return "set_track_mix:" + tid + ":mute";
            if (p.containsKey("solo")) return "set_track_mix:" + tid + ":solo";
        }
        if ("auto_mix".equals(act) || "auto_trim_vocal".equals(act) || "apply_autotune".equals(act) || "separate_stems".equals(act)) {
            return act;
        }
        if ("regenerate_track".equals(act) && p != null) {
            return "regenerate_track:" + p.getOrDefault("target_track", "");
        }
        if ("apply_drum_groove".equals(act) && p != null) {
            return "apply_drum_groove:" + p.getOrDefault("style", "");
        }
        if ("humanize_track".equals(act) && p != null) {
            return "humanize_track:" + p.getOrDefault("track_id", "harmony");
        }
        if ("transform_midi".equals(act) && p != null) {
            return "transform_midi:" + p.getOrDefault("track_id", "harmony") + ":" + p.getOrDefault("operation", "");
        }
        if ("export_project".equals(act) && p != null) {
            return "export_project:" + p.getOrDefault("format", "");
        }
        if ("set_fx_rack".equals(act) && p != null) {
            return "set_fx_rack:" + p.getOrDefault("track_id", "vocal");
        }
        return a.getId() != null ? a.getId() : act;
    }

    private static final List<Map<String, Object>> TOOL_DECLARATIONS = List.of(
            toolDecl("set_track_mix", "Adjust track volume, pan, mute, solo, locked, instrument, 3-band EQ, or reverb/delay send FX",
                    Map.ofEntries(
                            Map.entry("track_id", Map.of("type", "STRING", "description", "vocal|texture|drums|bass|harmony|lead")),
                            Map.entry("volume", Map.of("type", "NUMBER", "description", "0.0 to 1.2")),
                            Map.entry("pan", Map.of("type", "NUMBER", "description", "-1.0 to 1.0")),
                            Map.entry("low_db", Map.of("type", "NUMBER", "description", "-12 to 12")),
                            Map.entry("mid_db", Map.of("type", "NUMBER", "description", "-12 to 12")),
                            Map.entry("high_db", Map.of("type", "NUMBER", "description", "-12 to 12")),
                            Map.entry("reverb_send", Map.of("type", "NUMBER", "description", "0.0 to 1.0")),
                            Map.entry("delay_send", Map.of("type", "NUMBER", "description", "0.0 to 1.0")),
                            Map.entry("instrument", Map.of("type", "STRING", "description", "Preset name if MIDI track")),
                            Map.entry("mute", Map.of("type", "BOOLEAN")),
                            Map.entry("solo", Map.of("type", "BOOLEAN")),
                            Map.entry("locked", Map.of("type", "BOOLEAN"))
                    ), List.of("track_id")),
            toolDecl("manage_track", "Add a track (e.g. texture/harmony/lead), clear notes/clips, remove optional track, toggle lock, or swap instrument",
                    Map.of(
                            "operation", Map.of("type", "STRING", "description", "add|clear|remove|toggle_lock|set_instrument"),
                            "track_id", Map.of("type", "STRING", "description", "vocal|texture|drums|bass|harmony|lead"),
                            "instrument", Map.of("type", "STRING", "description", "grand_piano|electric_piano|acoustic_guitar|warm_pad|strings|flute|synth_lead|finger_bass|upright_bass|synth_bass|acoustic_kit|lofi_kit|electronic_808"),
                            "locked", Map.of("type", "BOOLEAN")
                    ), List.of("operation", "track_id")),
            toolDecl("apply_drum_groove", "Load a drum pattern preset matching current time signature and bars",
                    Map.of("style", Map.of("type", "STRING", "description", "pop|trap|lofi|edm|clear")),
                    List.of("style")),
            toolDecl("humanize_track", "Apply micro-timing humanization, velocity variation, and swing groove to an unlocked MIDI track",
                    Map.of(
                            "track_id", Map.of("type", "STRING", "description", "drums|bass|harmony|lead"),
                            "swing_pct", Map.of("type", "NUMBER", "description", "0 to 75"),
                            "velocity_jitter", Map.of("type", "INTEGER", "description", "0 to 25")
                    ), List.of("track_id")),
            toolDecl("transform_midi", "Transform an unlocked MIDI track: revoice chords (drop2|open|octave_up|octave_down), arpeggiate chords (up|down|up_down|broken_chill), or add section turnaround drum_fill",
                    Map.of(
                            "track_id", Map.of("type", "STRING", "description", "drums|bass|harmony|lead"),
                            "operation", Map.of("type", "STRING", "description", "revoice|arpeggiate|drum_fill"),
                            "pattern", Map.of("type", "STRING", "description", "drop2|open|octave_up|octave_down|up|down|up_down|broken_chill")
                    ), List.of("track_id", "operation")),
            toolDecl("edit_structure_and_dynamics", "Adjust time signature (4/4, 3/4, 6/8), total_bars (4-256), section energy (0.1-1.0), add or delete a section",
                    Map.of(
                            "time_signature", Map.of("type", "STRING", "description", "4/4|3/4|6/8"),
                            "total_bars", Map.of("type", "INTEGER", "description", "4 to 256"),
                            "target_section", Map.of("type", "STRING", "description", "Existing section name e.g. Chorus"),
                            "section_energy", Map.of("type", "NUMBER", "description", "0.1 to 1.0"),
                            "add_section_name", Map.of("type", "STRING", "description", "New section name e.g. Bridge"),
                            "delete_section_name", Map.of("type", "STRING", "description", "Existing section to remove e.g. Bridge"),
                            "section_bars", Map.of("type", "INTEGER", "description", "Bar count e.g. 4")
                    ), List.of()),
            toolDecl("update_lyrics_lines", "Replace or append specific lyric lines cleanly",
                    Map.of(
                            "append", Map.of("type", "BOOLEAN", "description", "true to append to existing lines, false/omit to replace"),
                            "lines", Map.of("type", "ARRAY", "items", Map.of(
                                    "type", "OBJECT",
                                    "properties", Map.of(
                                            "section", Map.of("type", "STRING"),
                                            "bar", Map.of("type", "INTEGER"),
                                            "text", Map.of("type", "STRING")
                                    )
                            ))
                    ), List.of("lines")),
            toolDecl("suggest_lyrics", "Generate new AI lyrics matching melody & rhythm",
                    Map.of("language", Map.of("type", "STRING"), "topic", Map.of("type", "STRING"), "section", Map.of("type", "STRING")),
                    List.of()),
            toolDecl("rearrange_chords", "Update chord progression and re-arrange unlocked backing tracks",
                    Map.of("suggestion", Map.of("type", "STRING"), "chords", Map.of("type", "ARRAY", "items", Map.of("type", "STRING"))),
                    List.of()),
            toolDecl("apply_autotune", "Apply vocal Auto-Tune preset and settings",
                    Map.of("preset", Map.of("type", "STRING", "description", "off|natural|balanced|modern"),
                            "retune_speed_ms", Map.of("type", "NUMBER"),
                            "humanize", Map.of("type", "NUMBER"),
                            "mix_percent", Map.of("type", "NUMBER"),
                            "auto_follow_project_key", Map.of("type", "BOOLEAN")),
                    List.of("preset")),
            toolDecl("auto_mix", "Run AI Auto-Mix balancing gain, vocal carve 2.2kHz, and -1.0 dBFS limiter", Map.of(), List.of()),
            toolDecl("auto_trim_vocal", "Auto-trim silence and align vocal clip timing", Map.of(), List.of()),
            toolDecl("set_mastering", "Update Mastering Limiter ceiling (<= -1.0 dBFS) and target LUFS (-20 to -8)",
                    Map.of("auto_mix_enabled", Map.of("type", "BOOLEAN"),
                            "target_lufs", Map.of("type", "NUMBER"),
                            "limiter_ceiling_db", Map.of("type", "NUMBER")),
                    List.of()),
            toolDecl("regenerate_track", "Regenerate a single unlocked MIDI track",
                    Map.of("target_track", Map.of("type", "STRING", "description", "drums|bass|harmony|lead")), List.of("target_track")),
            toolDecl("regenerate_song", "Re-run full Multi-Agent composition pipeline for the entire project",
                    Map.of("genre", Map.of("type", "STRING"), "mood", Map.of("type", "STRING"),
                            "output_mode", Map.of("type", "STRING"), "melody_mode", Map.of("type", "STRING"),
                            "structure_preset", Map.of("type", "STRING")),
                    List.of()),
            toolDecl("update_config", "Update BPM, Key, Scale, Title, Genre, Mood, Output Mode, Structure Preset, or Motif Position",
                    Map.of("bpm", Map.of("type", "NUMBER"), "key", Map.of("type", "STRING"), "scale", Map.of("type", "STRING"),
                            "title", Map.of("type", "STRING"), "genre", Map.of("type", "STRING"), "mood", Map.of("type", "STRING"),
                            "motif_position", Map.of("type", "STRING"), "output_mode", Map.of("type", "STRING"),
                            "structure_preset", Map.of("type", "STRING")),
                    List.of()),
            toolDecl("transport_control", "Control DAW playback or undo/redo history",
                    Map.of("command", Map.of("type", "STRING", "description", "play|stop|pause|loop|metronome|undo|redo")),
                    List.of("command")),
            toolDecl("navigate_tab", "Switch bottom dock tab in Studio",
                    Map.of("tab", Map.of("type", "STRING", "description", "sequencer|piano_roll|mixer|autotune|lyrics")), List.of("tab")),
            toolDecl("navigate_route", "Navigate to any application screen",
                    Map.of("route", Map.of("type", "STRING", "description", "/|/create|/library|/share|/creators|/settings|/studio|/login")), List.of("route")),
            toolDecl("switch_studio_mode", "Toggle between Quick preview mode and Pro DAW workstation",
                    Map.of("studio_mode", Map.of("type", "STRING", "description", "quick|pro")), List.of("studio_mode")),
            toolDecl("create_template", "Create a new starter DAW project and open Studio",
                    Map.of("genre", Map.of("type", "STRING", "description", "Pop|Lo-fi|Hip-hop|EDM|Ballad")), List.of("genre")),
            toolDecl("export_project", "Export audio, stems, MIDI, or .aimusic bundle",
                    Map.of("format", Map.of("type", "STRING", "description", "wav|mp3|flac|stems|midi|aimusic"), "bitrate", Map.of("type", "STRING")),
                    List.of("format")),
            toolDecl("save_checkpoint", "Save a named project version checkpoint in CloudDB",
                    Map.of("label", Map.of("type", "STRING")), List.of()),
            toolDecl("open_publish_modal", "Open Publish Master & Share Demo dialog in Studio", Map.of(), List.of()),
            toolDecl("open_collab_drawer", "Open Realtime Collab & Versions drawer in Studio",
                    Map.of("tab", Map.of("type", "STRING", "description", "collab|chat_lock|versions")), List.of()),
            toolDecl("test_health", "Run backend, Redis, Audio Worker, and LLM API Key diagnostic test", Map.of(), List.of()),
            toolDecl("clear_cache", "Clear temporary backend Redis cache or browser IndexedDB drafts",
                    Map.of("scope", Map.of("type", "STRING", "description", "backend|local")), List.of("scope")),
            toolDecl("separate_stems", "Separate uploaded or project audio into synchronized Vocal and Beat/Instrumental clips",
                    Map.of("source_ref", Map.of("type", "STRING", "description", "Optional mem:// ref")), List.of()),
            toolDecl("set_automation", "Set multi-parameter Web Audio automation keyframes (volume|pan|filter|reverb) on a track",
                    Map.of(
                            "track_id", Map.of("type", "STRING", "description", "vocal|texture|drums|bass|harmony|lead"),
                            "parameter", Map.of("type", "STRING", "description", "volume|pan|filter|reverb"),
                            "points", Map.of("type", "ARRAY", "items", Map.of(
                                    "type", "OBJECT",
                                    "properties", Map.of(
                                            "bar", Map.of("type", "NUMBER"),
                                            "value", Map.of("type", "NUMBER")
                                    )
                            ))
                    ), List.of("track_id", "parameter", "points")),
            toolDecl("set_fx_rack", "Configure per-track Dynamics Compressor, Stereo Width, Kick-linked Sidechain Ducking, Saturation, and optional Master FX Rack parameters",
                    Map.ofEntries(
                            Map.entry("track_id", Map.of("type", "STRING", "description", "vocal|texture|drums|bass|harmony|lead")),
                            Map.entry("comp_threshold_db", Map.of("type", "NUMBER", "description", "-60.0 to 0.0 dB")),
                            Map.entry("comp_ratio", Map.of("type", "NUMBER", "description", "1.0 (bypass) to 20.0")),
                            Map.entry("stereo_width", Map.of("type", "NUMBER", "description", "0.0 (mono) to 2.0 (wide)")),
                            Map.entry("sidechain_duck", Map.of("type", "NUMBER", "description", "0.0 to 1.0")),
                            Map.entry("saturation", Map.of("type", "NUMBER", "description", "0.0 to 1.0")),
                            Map.entry("master_comp_amount", Map.of("type", "NUMBER", "description", "0.0 to 1.0")),
                            Map.entry("master_stereo_width", Map.of("type", "NUMBER", "description", "0.5 to 2.0")),
                            Map.entry("master_warmth", Map.of("type", "NUMBER", "description", "0.0 to 1.0"))
                    ), List.of("track_id"))
    );

    private static Map<String, Object> toolDecl(String name, String description, Map<String, Object> properties, List<String> required) {
        Map<String, Object> schema = new LinkedHashMap<>();
        schema.put("type", "OBJECT");
        schema.put("properties", properties);
        if (required != null && !required.isEmpty()) {
            schema.put("required", required);
        }
        return Map.of("name", name, "description", description, "parameters", schema);
    }
}
