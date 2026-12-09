package com.aimusic.studio.agents;

import com.aimusic.studio.audio.JavaAudioFallbackService;
import com.aimusic.studio.cloud.CloudProjectAccessService;
import com.aimusic.studio.cloud.ObjectStorageService;
import com.aimusic.studio.model.AudioClip;
import com.aimusic.studio.model.LyricLine;
import com.aimusic.studio.model.ProjectAnalysis;
import com.aimusic.studio.model.ProjectConfig;
import com.aimusic.studio.model.ProjectState;
import com.aimusic.studio.model.SongSection;
import com.aimusic.studio.model.TrackState;
import com.aimusic.studio.store.ProjectStateStore;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

/**
 * Synthesizes sung/performed vocal audio tracks via Gemini TTS ({@code gemini-3.8-flash-tts})
 * or Paid-tier {@code lyria-3.5}, resamples to project sample rate (44.1 kHz), persists audio refs,
 * and attaches aligned {@link AudioClip} entries onto {@code tracks.vocal}.
 */
@Service
public class VocalSynthesisService {

    private static final Logger log = LoggerFactory.getLogger(VocalSynthesisService.class);
    private static final List<String> ALLOWED_VOICES = List.of("Kore", "Aoede", "Puck", "Charon", "Fenrir");

    private final GeminiProviderClient geminiClient;
    private final LlmAdapter llmAdapter;
    private final JavaAudioFallbackService audioFallback;
    private final ProjectStateStore store;
    private final CloudProjectAccessService projectAccess;
    private final ObjectStorageService objectStorage;

    public VocalSynthesisService(
            GeminiProviderClient geminiClient,
            LlmAdapter llmAdapter,
            JavaAudioFallbackService audioFallback,
            ProjectStateStore store
    ) {
        this(geminiClient, llmAdapter, audioFallback, store, null, null);
    }

    @Autowired
    public VocalSynthesisService(
            GeminiProviderClient geminiClient,
            LlmAdapter llmAdapter,
            JavaAudioFallbackService audioFallback,
            ProjectStateStore store,
            @Autowired(required = false) CloudProjectAccessService projectAccess,
            @Autowired(required = false) ObjectStorageService objectStorage
    ) {
        this.geminiClient = geminiClient;
        this.llmAdapter = llmAdapter;
        this.audioFallback = audioFallback;
        this.store = store;
        this.projectAccess = projectAccess;
        this.objectStorage = objectStorage;
    }

    public record SynthesisOutcome(
            boolean usedGeminiAudio,
            String method,
            int clipsAdded,
            String note
    ) {}

    public SynthesisOutcome populateFullSongVocals(ProjectState state) throws InterruptedException {
        if (state == null || state.getConfig() == null) {
            return new SynthesisOutcome(false, "skipped", 0, "Missing project config");
        }
        String apiKey = llmAdapter != null ? llmAdapter.effectiveGeminiKey() : "";
        boolean explicitEnable = Boolean.TRUE.equals(state.getConfig().getEnableAiVocals());
        if (!LlmAdapter.isValidKey(apiKey) || !LlmContextHolder.hasRemainingBudget()
                || (!explicitEnable && llmAdapter.resolveProvider("lyricist", null) == LlmAdapter.Provider.MOCK)) {
            return new SynthesisOutcome(false, "mock_skipped", 0, "External Gemini key inactive or budget exhausted");
        }

        ProjectConfig cfg = state.getConfig();
        String geminiMode = cfg.getGeminiMode() != null ? cfg.getGeminiMode().toLowerCase(Locale.ROOT) : "auto";
        String voice = resolveVoice(cfg.getVocalVoice(), cfg.getGenre());
        String style = resolveVocalStyle(cfg.getGenre(), cfg.getMood());

        // 1. Try Paid-tier Lyria 3.5 first when requested or auto (fast-skips if key already known Free-tier)
        if ("lyria".equals(geminiMode) || "auto".equals(geminiMode)) {
            try {
                String lyriaPrompt = buildLyriaSongPrompt(state);
                int timeout = LlmContextHolder.getEffectiveTimeoutSeconds(75);
                GeminiProviderClient.AudioResult lyriaRes = geminiClient.generateMusicWithLyria(lyriaPrompt, apiKey, timeout);
                if (lyriaRes != null && lyriaRes.audioBytes() != null && lyriaRes.audioBytes().length > 64) {
                    byte[] audioBytes = normalizeToProjectRate(
                            lyriaRes.audioBytes(), state.getAnalysis(), lyriaRes.mimeType());
                    String ref = "mem://ai_song/" + state.getProjectId() + "_lyria.wav";
                    persistAudioBytes(ref, audioBytes);

                    TrackState texture = state.getTracks().computeIfAbsent("texture", k -> TrackState.audioTrack(0.92, 0.0));
                    texture.setMute(false);
                    AudioClip songClip = new AudioClip("clip_lyria_song", ref, 1.0, 0.0);
                    texture.setClips(new ArrayList<>(List.of(songClip)));
                    for (String midiTrack : List.of("drums", "bass", "harmony", "lead")) {
                        TrackState mt = state.getTracks().get(midiTrack);
                        if (mt != null) mt.setMute(true);
                    }
                    state.getAudioAssets().setAccompanimentRef(ref);
                    if (lyriaRes.text() != null && !lyriaRes.text().isBlank()
                            && (state.getLyrics() == null || state.getLyrics().getLines().isEmpty())) {
                        state.setLyrics(parseLyriaLyrics(lyriaRes.text(), state));
                    }
                    return new SynthesisOutcome(true, "lyria-3.5", 1, "Generated stereo song via lyria-3.5");
                }
            } catch (InterruptedException ex) {
                Thread.currentThread().interrupt();
                throw ex;
            } catch (Exception ex) {
                log.info("Lyria 3.5 unavailable on current key ({}); proceeding with Gemini arrangement + gemini-3.8-flash-tts vocal track.", ex.getMessage());
            }
        }

        // 2. Hybrid Free/Paid-tier pipeline: Gemini TTS vocal sections aligned onto multi-track Studio arrangement
        if (state.getLyrics() == null || state.getLyrics().getLines() == null || state.getLyrics().getLines().isEmpty()) {
            return new SynthesisOutcome(false, "no_lyrics", 0, "No lyrics lines to synthesize");
        }

        List<SectionSpeechPlan> plans = buildSectionSpeechPlans(state);
        if (plans.isEmpty()) {
            return new SynthesisOutcome(false, "no_sections", 0, "No vocal sections mapped");
        }

        TrackState vocalTrack = state.getTracks().computeIfAbsent("vocal", k -> TrackState.audioTrack(0.95, 0.0));
        List<AudioClip> clips = new ArrayList<>();
        if (vocalTrack.getClips() != null) {
            for (AudioClip existing : vocalTrack.getClips()) {
                if (existing != null && existing.getId() != null && !existing.getId().startsWith("clip_ai_vocal_")) {
                    clips.add(existing);
                }
            }
        }

        String primaryVocalRef = null;
        int added = 0;
        for (int i = 0; i < plans.size(); i++) {
            if (Thread.currentThread().isInterrupted()) {
                throw new InterruptedException("Vocal synthesis interrupted");
            }
            if (!LlmContextHolder.hasRemainingBudget()) {
                log.info("Stopping Gemini TTS vocal synthesis early due to exhausted job budget.");
                break;
            }
            SectionSpeechPlan plan = plans.get(i);
            try {
                if (i > 0) {
                    Thread.sleep(350L);
                }
                int timeout = LlmContextHolder.getEffectiveTimeoutSeconds(40);
                GeminiProviderClient.AudioResult tts = synthesizeTtsWithBackoff(
                        plan.text(), style, voice, apiKey, timeout);
                if (tts == null || tts.audioBytes() == null || tts.audioBytes().length <= 44) {
                    continue;
                }
                byte[] resampledWav = normalizeToProjectRate(tts.audioBytes(), state.getAnalysis(), tts.mimeType());
                JavaAudioFallbackService.DecodedWav decoded = audioFallback.decodeWavBytes(resampledWav);
                double durSec = decoded.sampleRate() > 0
                        ? (double) decoded.mono().length / decoded.sampleRate() : 4.0;

                String clipId = "clip_ai_vocal_" + (i + 1) + "_" + UUID.randomUUID().toString().replace("-", "").substring(0, 6);
                String audioRef = "mem://clips/" + state.getProjectId() + "/" + clipId + ".wav";
                persistAudioBytes(audioRef, resampledWav);

                AudioClip clip = new AudioClip(clipId, audioRef, plan.startBar(), 0.0);
                int totalBars = state.getSongStructure() != null && state.getSongStructure().getTotalBars() > 0
                        ? state.getSongStructure().getTotalBars() : Math.max(1, (int) Math.ceil(plan.startBar()));
                double bpm = state.getAnalysis() != null && state.getAnalysis().getBpm() > 0 ? state.getAnalysis().getBpm() : 120.0;
                int beatsPerBar = state.getAnalysis() != null ? MusicTheory.beatsPerBarFromTs(state.getAnalysis().getTimeSignature()) : 4;
                double secPerBar = (beatsPerBar * 60.0) / bpm;
                double remainingSongSec = Math.max(1.0, (totalBars - Math.max(1.0, plan.startBar()) + 1.0) * secPerBar);
                double clippedEnd = Math.min(durSec, Math.min(plan.maxDurationSec(), remainingSongSec));
                clip.setTrimEndSec(Math.round(clippedEnd * 1000.0) / 1000.0);
                clip.setFadeInMs(25.0);
                clip.setFadeOutMs(45.0);
                clip.setOffsetMs(0.0);
                clips.add(clip);
                if (primaryVocalRef == null) {
                    primaryVocalRef = audioRef;
                }
                added++;
            } catch (InterruptedException ex) {
                Thread.currentThread().interrupt();
                throw ex;
            } catch (Exception ex) {
                log.warn("Gemini TTS vocal synthesis failed for section '{}': {}", plan.sectionName(), ex.getMessage());
            }
        }

        if (added > 0) {
            vocalTrack.setMute(false);
            vocalTrack.setClips(clips);
            if (state.getAudioAssets().getTunedVocalRef() == null || state.getAudioAssets().getTunedVocalRef().isBlank()) {
                state.getAudioAssets().setTunedVocalRef(primaryVocalRef);
            }
            if (state.getAudioAssets().getDryDenoisedRef() == null || state.getAudioAssets().getDryDenoisedRef().isBlank()) {
                state.getAudioAssets().setDryDenoisedRef(primaryVocalRef);
            }
            return new SynthesisOutcome(true, "gemini-3.8-flash-tts", added,
                    "Synthesized " + added + " AI vocal sections (" + voice + ") aligned to beat.");
        }
        return new SynthesisOutcome(false, "tts_failed", 0, "Could not synthesize vocal sections via Gemini TTS");
    }

    private GeminiProviderClient.AudioResult synthesizeTtsWithBackoff(
            String text,
            String style,
            String voice,
            String apiKey,
            int timeoutSeconds
    ) throws Exception {
        try {
            return geminiClient.synthesizeVocalTts(text, style, voice, apiKey, timeoutSeconds);
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            throw ex;
        } catch (Exception firstEx) {
            String msg = firstEx.getMessage() != null ? firstEx.getMessage().toLowerCase(Locale.ROOT) : "";
            boolean transientErr = msg.contains("429") || msg.contains("503") || msg.contains("500")
                    || msg.contains("502") || msg.contains("resource_exhausted") || msg.contains("timed out");
            if (!transientErr || Thread.currentThread().isInterrupted()) {
                throw firstEx;
            }
            log.info("Retrying Gemini TTS section after transient backoff ({})", firstEx.getMessage());
            Thread.sleep(2500L);
            return geminiClient.synthesizeVocalTts(text, style, voice, apiKey, timeoutSeconds);
        }
    }

    public AudioClip synthesizeSingleSectionClip(
            ProjectState state,
            String lyricsText,
            double startBar,
            String voice,
            String style
    ) throws Exception {
        String apiKey = llmAdapter != null ? llmAdapter.effectiveGeminiKey() : "";
        if (!LlmAdapter.isValidKey(apiKey)) {
            throw new IllegalStateException("Chua cau hinh GEMINI_API_KEY hop le de tao giong hat AI.");
        }
        String cleaned = cleanTranscript(lyricsText);
        if (cleaned.isBlank()) {
            throw new IllegalArgumentException("Noi dung loi hat khong duoc de trong.");
        }
        String chosenVoice = resolveVoice(voice, state.getConfig() != null ? state.getConfig().getGenre() : "Pop");
        String chosenStyle = (style != null && !style.isBlank())
                ? style.trim()
                : resolveVocalStyle(
                        state.getConfig() != null ? state.getConfig().getGenre() : "Pop",
                        state.getConfig() != null ? state.getConfig().getMood() : "Warm");

        GeminiProviderClient.AudioResult tts = geminiClient.synthesizeVocalTts(
                cleaned, chosenStyle, chosenVoice, apiKey, 45);
        byte[] resampledWav = normalizeToProjectRate(tts.audioBytes(), state.getAnalysis(), tts.mimeType());
        JavaAudioFallbackService.DecodedWav decoded = audioFallback.decodeWavBytes(resampledWav);
        double durSec = decoded.sampleRate() > 0 ? (double) decoded.mono().length / decoded.sampleRate() : 4.0;

        String clipId = "clip_ai_vocal_" + UUID.randomUUID().toString().replace("-", "").substring(0, 8);
        String audioRef = "mem://clips/" + state.getProjectId() + "/" + clipId + ".wav";
        persistAudioBytes(audioRef, resampledWav);

        AudioClip clip = new AudioClip(clipId, audioRef, Math.max(1.0, startBar), 0.0);
        clip.setTrimEndSec(Math.round(durSec * 1000.0) / 1000.0);
        clip.setFadeInMs(20.0);
        clip.setFadeOutMs(40.0);
        clip.setOffsetMs(0.0);

        TrackState vocalTrack = state.getTracks().computeIfAbsent("vocal", k -> TrackState.audioTrack(0.95, 0.0));
        vocalTrack.setMute(false);
        if (vocalTrack.getClips() == null) {
            vocalTrack.setClips(new ArrayList<>());
        }
        vocalTrack.getClips().add(clip);
        if (state.getAudioAssets().getTunedVocalRef() == null || state.getAudioAssets().getTunedVocalRef().isBlank()) {
            state.getAudioAssets().setTunedVocalRef(audioRef);
        }
        return clip;
    }

    private byte[] normalizeToProjectRate(byte[] audioBytes, ProjectAnalysis analysis, String mimeType) {
        int targetSr = 44100;
        JavaAudioFallbackService.DecodedWav decoded = audioFallback.decodeAudioOrWav(audioBytes, mimeType, targetSr);
        int origSr = decoded.sampleRate() > 0 ? decoded.sampleRate() : targetSr;
        float[] mono = decoded.mono();
        float[] trimmed = trimEdgeSilence(mono, origSr);
        float[] resampled = audioFallback.resampleLinear(trimmed, origSr, targetSr);
        normalizePeak(resampled, 0.85f);
        return audioFallback.encodeWavMono(resampled, targetSr);
    }

    private void persistAudioBytes(String ref, byte[] bytes) {
        if (store != null) {
            store.saveAudioBytes(ref, bytes);
        }
    }

    private record SectionSpeechPlan(String sectionName, double startBar, double maxDurationSec, String text) {}

    private List<SectionSpeechPlan> buildSectionSpeechPlans(ProjectState state) {
        ProjectAnalysis analysis = state.getAnalysis() != null ? state.getAnalysis() : new ProjectAnalysis();
        double bpm = analysis.getBpm() > 0 ? analysis.getBpm() : 100.0;
        int beatsPerBar = MusicTheory.beatsPerBarFromTs(analysis.getTimeSignature());
        double secPerBar = (beatsPerBar * 60.0) / bpm;

        List<SongSection> sections = state.getSongStructure() != null && state.getSongStructure().getSections() != null
                ? state.getSongStructure().getSections()
                : List.of();
        List<LyricLine> lines = state.getLyrics() != null && state.getLyrics().getLines() != null
                ? state.getLyrics().getLines()
                : List.of();

        Map<String, List<LyricLine>> bySection = new LinkedHashMap<>();
        for (LyricLine line : lines) {
            if (line == null || line.getText() == null || line.getText().isBlank()) continue;
            String key = line.getSection() != null ? line.getSection().trim() : "Main";
            bySection.computeIfAbsent(key, k -> new ArrayList<>()).add(line);
        }

        List<SectionSpeechPlan> plans = new ArrayList<>();
        if (!sections.isEmpty()) {
            for (SongSection sec : sections) {
                int secStart = Math.max(1, sec.getStartBar());
                int secEnd = secStart + Math.max(1, sec.getBars()) - 1;
                List<LyricLine> matched = new ArrayList<>();
                for (LyricLine l : lines) {
                    if (l != null && l.getText() != null && !l.getText().isBlank()
                            && l.getBar() >= secStart && l.getBar() <= secEnd) {
                        matched.add(l);
                    }
                }
                if (matched.isEmpty()) {
                    matched = bySection.get(sec.getName());
                }
                if (matched == null || matched.isEmpty()) {
                    for (Map.Entry<String, List<LyricLine>> entry : bySection.entrySet()) {
                        if (entry.getKey().equalsIgnoreCase(sec.getName())) {
                            matched = entry.getValue();
                            break;
                        }
                    }
                }
                if (matched == null || matched.isEmpty()) continue;
                StringBuilder sb = new StringBuilder();
                for (LyricLine l : matched) {
                    String c = cleanTranscript(l.getText());
                    if (!c.isBlank()) {
                        if (sb.length() > 0) sb.append(". ");
                        sb.append(c);
                    }
                }
                if (sb.length() > 0) {
                    double maxSec = Math.max(1.0, Math.max(1, sec.getBars()) * secPerBar);
                    plans.add(new SectionSpeechPlan(sec.getName(), sec.getStartBar(), maxSec, sb.toString()));
                }
                if (plans.size() >= 8) break;
            }
        }
        if (plans.isEmpty() && !lines.isEmpty()) {
            StringBuilder sb = new StringBuilder();
            double startBar = lines.get(0).getBar() > 0 ? lines.get(0).getBar() : 1.0;
            for (LyricLine l : lines) {
                String c = cleanTranscript(l.getText());
                if (!c.isBlank()) {
                    if (sb.length() > 0) sb.append(". ");
                    sb.append(c);
                }
            }
            if (sb.length() > 0) {
                plans.add(new SectionSpeechPlan("Chorus", startBar, 24.0, sb.toString()));
            }
        }
        return plans;
    }

    private static String cleanTranscript(String raw) {
        if (raw == null) return "";
        return raw.replaceAll("\\[[^\\]]+\\]", " ")
                .replaceAll("\\s+", " ")
                .trim();
    }

    private static float[] trimEdgeSilence(float[] samples, int sr) {
        if (samples == null || samples.length == 0) return samples;
        int start = 0;
        int end = samples.length - 1;
        while (start < end && Math.abs(samples[start]) < 0.008f) start++;
        if (start == end && Math.abs(samples[start]) < 0.008f) {
            return samples;
        }
        while (end > start && Math.abs(samples[end]) < 0.008f) end--;
        int pad = Math.min(start, (int) (sr * 0.04));
        start = Math.max(0, start - pad);
        end = Math.min(samples.length - 1, end + pad);
        float[] out = new float[Math.max(1, end - start + 1)];
        System.arraycopy(samples, start, out, 0, out.length);
        return out;
    }

    private static void normalizePeak(float[] samples, float targetPeak) {
        float peak = 0f;
        for (float s : samples) {
            float a = Math.abs(s);
            if (a > peak) peak = a;
        }
        if (peak > 1e-4f) {
            float gain = targetPeak / peak;
            for (int i = 0; i < samples.length; i++) {
                samples[i] = Math.max(-0.98f, Math.min(0.98f, samples[i] * gain));
            }
        }
    }

    private static String resolveVoice(String requested, String genre) {
        if (requested != null && !requested.isBlank()) {
            for (String v : ALLOWED_VOICES) {
                if (v.equalsIgnoreCase(requested.trim())) return v;
            }
        }
        String g = genre != null ? genre.toLowerCase(Locale.ROOT) : "";
        if (g.contains("hip-hop") || g.contains("rap")) return "Fenrir";
        if (g.contains("ballad") || g.contains("acoustic") || g.contains("r&b")) return "Aoede";
        if (g.contains("lo-fi")) return "Puck";
        return "Kore";
    }

    private static String resolveVocalStyle(String genre, String mood) {
        String g = genre != null ? genre.toLowerCase(Locale.ROOT) : "pop";
        String m = mood != null ? mood.toLowerCase(Locale.ROOT) : "warm";
        if (g.contains("hip-hop") || g.contains("rap")) {
            return "confident rhythmic vocal cadence with tight punchy delivery";
        }
        if (g.contains("lo-fi") || g.contains("ballad") || g.contains("acoustic")) {
            return "warm intimate melodic singing style, soft breathy phrasing, emotional and gentle";
        }
        return "expressive melodic singing performance matching " + m + " " + g + " mood";
    }

    private static String buildLyriaSongPrompt(ProjectState state) {
        ProjectConfig cfg = state.getConfig();
        ProjectAnalysis a = state.getAnalysis();
        return String.format(Locale.ROOT,
                "Full %s song (%s mood), %.0f BPM, key %s %s, catchy vocals with clear lyrics. Theme: %s",
                cfg.getGenre(), cfg.getMood(), a.getBpm(), a.getDetectedKey(), a.getDetectedScale(),
                cfg.getUserPrompt() != null && !cfg.getUserPrompt().isBlank() ? cfg.getUserPrompt() : cfg.getTitle());
    }

    private static com.aimusic.studio.model.ProjectLyrics parseLyriaLyrics(String text, ProjectState state) {
        List<LyricLine> lines = new ArrayList<>();
        String currentSection = "Verse 1";
        int bar = 1;
        for (String rawLine : text.split("\\r?\\n")) {
            String trimmed = rawLine.trim();
            if (trimmed.isEmpty()) continue;
            if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
                currentSection = trimmed.substring(1, trimmed.length() - 1).trim();
                continue;
            }
            lines.add(new LyricLine(currentSection, bar, trimmed));
            bar = Math.min(Math.max(1, state.getSongStructure().getTotalBars()), bar + 2);
        }
        return new com.aimusic.studio.model.ProjectLyrics(
                state.getConfig().getLanguage() != null ? state.getConfig().getLanguage() : "en", lines);
    }
}
