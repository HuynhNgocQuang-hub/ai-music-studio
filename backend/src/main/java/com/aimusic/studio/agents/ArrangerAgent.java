package com.aimusic.studio.agents;

import com.aimusic.studio.model.AudioClip;
import com.aimusic.studio.model.ChordEvent;
import com.aimusic.studio.model.MidiNote;
import com.aimusic.studio.model.ProjectAnalysis;
import com.aimusic.studio.model.ProjectConfig;
import com.aimusic.studio.model.ProjectState;
import com.aimusic.studio.model.SongSection;
import com.aimusic.studio.model.SongStructure;
import com.aimusic.studio.model.TrackState;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

@Service
public class ArrangerAgent {

    private static final List<String> MIDI_TRACK_NAMES = List.of("drums", "bass", "harmony", "lead");

    private static final Map<String, Map<String, String>> GENRE_INSTRUMENTS = Map.of(
            "pop", Map.of("drums", "acoustic_kit", "bass", "finger_bass", "harmony", "grand_piano", "lead", "electric_piano"),
            "ballad", Map.of("drums", "brush_kit", "bass", "fretless_bass", "harmony", "grand_piano", "lead", "flute"),
            "chill", Map.of("drums", "brush_kit", "bass", "warm_sub_bass", "harmony", "grand_piano", "lead", "flute"),
            "lo-fi", Map.of("drums", "lofi_kit", "bass", "warm_sub_bass", "harmony", "rhodes_ep", "lead", "muted_guitar"),
            "lofi", Map.of("drums", "lofi_kit", "bass", "warm_sub_bass", "harmony", "rhodes_ep", "lead", "muted_guitar"),
            "r&b", Map.of("drums", "rnb_kit", "bass", "synth_bass", "harmony", "electric_piano", "lead", "synth_lead"),
            "hip-hop", Map.of("drums", "808_kit", "bass", "808_bass", "harmony", "dark_pad", "lead", "pluck_synth"),
            "edm", Map.of("drums", "electronic_kit", "bass", "saw_bass", "harmony", "supersaw_pad", "lead", "bright_lead"),
            "acoustic", Map.of("drums", "cajon_kit", "bass", "upright_bass", "harmony", "acoustic_guitar", "lead", "flute"),
            "rock", Map.of("drums", "rock_kit", "bass", "pick_bass", "harmony", "overdrive_guitar", "lead", "lead_guitar")
    );

    private final LlmAdapter llm;

    public ArrangerAgent(LlmAdapter llm) {
        this.llm = llm;
    }

    public Map<String, TrackState> arrange(
            ProjectState projectState,
            List<MidiNote> melodyNotes,
            String targetTrack,
            String instrumentOverride,
            List<String> lockedTracks,
            String qaFeedback
    ) {
        ProjectConfig cfg = projectState.getConfig() != null ? projectState.getConfig() : new ProjectConfig();
        ProjectAnalysis analysis = projectState.getAnalysis() != null ? projectState.getAnalysis() : new ProjectAnalysis();
        SongStructure structure = projectState.getSongStructure() != null ? projectState.getSongStructure() : new SongStructure();
        Map<String, TrackState> existingTracks = projectState.getTracks() != null ? projectState.getTracks() : new LinkedHashMap<>();

        String genre = cfg.getGenre();
        String outputMode = cfg.getOutputMode().toLowerCase(Locale.ROOT);
        int beatsPerBar = MusicTheory.beatsPerBarFromTs(analysis.getTimeSignature());
        String key = analysis.getDetectedKey();
        String scale = analysis.getDetectedScale();
        List<Integer> scalePcs = MusicTheory.getScalePitchClasses(key, scale);

        int totalBars = Math.max(1, structure.getTotalBars());
        List<SongSection> sections = structure.getSections() != null && !structure.getSections().isEmpty()
                ? structure.getSections()
                : List.of(new SongSection("Main", 1, totalBars, 0.7, true));

        List<ChordEvent> chords = structure.getChords() != null ? structure.getChords() : List.of();
        Map<Integer, String> chordByBar = new HashMap<>();
        for (ChordEvent c : chords) {
            if (c != null && c.getSymbol() != null && !c.getSymbol().isBlank()) {
                chordByBar.put(c.getBar(), c.getSymbol());
            }
        }
        String fallbackChord = MusicTheory.chordNameFromRoot(
                MusicTheory.parseKeyRoot(key),
                scale != null && scale.toLowerCase(Locale.ROOT).contains("minor") ? "m" : ""
        );
        for (int b = 1; b <= totalBars; b++) {
            chordByBar.putIfAbsent(b, fallbackChord);
        }

        Map<String, String> instruments = selectInstruments(genre);

        Set<String> lockedSet = new HashSet<>();
        if (lockedTracks != null) {
            for (String lt : lockedTracks) {
                if (lt != null) lockedSet.add(lt.toLowerCase(Locale.ROOT));
            }
        }
        for (Map.Entry<String, TrackState> entry : existingTracks.entrySet()) {
            if (entry.getValue() != null && entry.getValue().isLocked()) {
                lockedSet.add(entry.getKey().toLowerCase(Locale.ROOT));
            }
        }

        boolean includeLead = shouldIncludeLead(cfg, outputMode);
        Set<String> tracksToBuild = new HashSet<>();
        if (targetTrack != null && !targetTrack.isBlank()) {
            tracksToBuild.add(targetTrack.toLowerCase(Locale.ROOT));
        } else {
            tracksToBuild.addAll(List.of("drums", "bass", "harmony"));
            if (includeLead) {
                tracksToBuild.add("lead");
            }
            tracksToBuild.removeAll(lockedSet);
        }

        LlmAdapter.LlmResponse guidanceResp = tracksToBuild.isEmpty() ? null : llm.generateJson(
                String.format(
                        "Arrange MIDI tracks %s for genre='%s', bars=%d, time_signature='%s', key=%s %s, qa_feedback='%s'. "
                                + "Return JSON keys drum_groove (standard|driving|sparse|halftime), "
                                + "bass_pattern (standard|octave|walking|syncopated), harmony_style (auto|sustained|stabs|arpeggio).",
                        tracksToBuild, genre, totalBars, analysis.getTimeSignature(), key, scale,
                        qaFeedback != null ? qaFeedback : ""
                ),
                "You are a MIDI arranger. Return concise JSON arrangement guidance.",
                "arranger",
                null
        );
        Map<String, Object> guidance = guidanceResp != null && guidanceResp.data() != null
                ? guidanceResp.data() : Map.of();
        String qaHint = qaFeedback != null ? qaFeedback.toLowerCase(Locale.ROOT) : "";
        String drumGroove = extractArrangementToken(guidance, "drum_groove", qaHint,
                List.of("halftime", "sparse", "driving"), "standard");
        String bassPattern = extractArrangementToken(guidance, "bass_pattern", qaHint,
                List.of("walking", "octave", "syncopated"), "standard");
        String harmonyStyle = extractArrangementToken(guidance, "harmony_style", qaHint,
                List.of("arpeggio", "sustained", "stabs"), "auto");

        Map<String, TrackState> resultTracks = new LinkedHashMap<>();
        for (Map.Entry<String, TrackState> entry : existingTracks.entrySet()) {
            TrackState copied = copyTrack(entry.getValue());
            if (copied != null) {
                resultTracks.put(entry.getKey(), copied);
            }
        }

        String vocalRef = resolveVocalRef(projectState);
        double defaultVocalStartBar = ("accompaniment".equals(outputMode) && Boolean.TRUE.equals(cfg.getAddCountInTail()))
                ? 2.0 : 1.0;
        if (!resultTracks.containsKey("vocal")) {
            TrackState vocal = TrackState.audioTrack(0.9, 0.0);
            if (vocalRef != null) {
                AudioClip clip = new AudioClip("clip_vocal_1", vocalRef, defaultVocalStartBar, 0.0);
                clip.setFadeInMs(15.0);
                vocal.getClips().add(clip);
            }
            resultTracks.put("vocal", vocal);
        } else if ((targetTrack == null || targetTrack.isBlank()) && "accompaniment".equals(outputMode)) {
            TrackState existingVocal = resultTracks.get("vocal");
            if (existingVocal != null) {
                if (existingVocal.getClips() == null) {
                    existingVocal.setClips(new ArrayList<>());
                }
                if (existingVocal.getClips().isEmpty() && vocalRef != null) {
                    AudioClip clip = new AudioClip("clip_vocal_1", vocalRef, defaultVocalStartBar, 0.0);
                    clip.setFadeInMs(15.0);
                    existingVocal.getClips().add(clip);
                } else if (existingVocal.getClips().size() == 1) {
                    AudioClip first = existingVocal.getClips().get(0);
                    if (first != null && "clip_vocal_1".equals(first.getId()) && first.getOffsetMs() == 0.0 && first.getTrimStartSec() == 0.0) {
                        first.setStartBar(defaultVocalStartBar);
                    }
                }
            }
        }

        List<MidiNote> srcMelody = melodyNotes != null ? melodyNotes : analysis.getRawMelodyMidi();
        List<MidiNote> normalizedMelody = new ArrayList<>();
        if (srcMelody != null) {
            for (MidiNote n : srcMelody) {
                MidiNote norm = MusicTheory.normalizeMidiNote(n);
                if (norm != null) {
                    normalizedMelody.add(norm);
                }
            }
        }

        for (String trackName : MIDI_TRACK_NAMES) {
            if (!tracksToBuild.contains(trackName)) {
                if (!resultTracks.containsKey(trackName)) {
                    TrackState empty = TrackState.midiTrack(instruments.get(trackName), 0.75, 0.0);
                    empty.setLocked(lockedSet.contains(trackName));
                    resultTracks.put(trackName, empty);
                } else if ("lead".equals(trackName) && (targetTrack == null || targetTrack.isBlank())
                        && !includeLead && !lockedSet.contains("lead")) {
                    resultTracks.get(trackName).setNotes(new ArrayList<>());
                }
                continue;
            }

            TrackState existingMeta = resultTracks.get(trackName);
            boolean isTarget = targetTrack != null && targetTrack.equalsIgnoreCase(trackName);
            boolean existingIsUnmodifiedDefault = existingMeta == null
                    || existingMeta.getInstrument() == null
                    || existingMeta.getNotes() == null
                    || existingMeta.getNotes().isEmpty()
                    || isDefaultTrackInstrument(trackName, existingMeta.getInstrument());
            String instName = (isTarget && instrumentOverride != null && !instrumentOverride.isBlank())
                    ? instrumentOverride
                    : (existingIsUnmodifiedDefault ? instruments.get(trackName) : existingMeta.getInstrument());

            List<MidiNote> notes;
            double defaultVol;
            switch (trackName) {
                case "drums" -> {
                    notes = generateDrums(totalBars, beatsPerBar, sections, genre, drumGroove);
                    defaultVol = 0.72;
                }
                case "bass" -> {
                    notes = generateBass(totalBars, beatsPerBar, chordByBar, sections, genre, bassPattern);
                    defaultVol = 0.76;
                }
                case "harmony" -> {
                    notes = generateHarmony(totalBars, beatsPerBar, chordByBar, sections, genre, harmonyStyle, scalePcs);
                    defaultVol = 0.65;
                }
                default -> {
                    notes = generateLead(totalBars, beatsPerBar, chordByBar, sections, normalizedMelody, scalePcs, genre);
                    defaultVol = 0.62;
                }
            }

            TrackState built = new TrackState();
            built.setType("midi");
            built.setLocked(existingMeta != null && existingMeta.isLocked());
            built.setMute(existingMeta != null && existingMeta.isMute());
            built.setSolo(existingMeta != null && existingMeta.isSolo());
            built.setVolume(existingMeta != null ? existingMeta.getVolume() : defaultVol);
            built.setPan(existingMeta != null ? existingMeta.getPan() : 0.0);
            built.setLowDb(existingMeta != null ? existingMeta.getLowDb() : 0.0);
            built.setMidDb(existingMeta != null ? existingMeta.getMidDb() : 0.0);
            built.setHighDb(existingMeta != null ? existingMeta.getHighDb() : 0.0);
            built.setReverbSend(existingMeta != null ? existingMeta.getReverbSend() : 0.0);
            built.setDelaySend(existingMeta != null ? existingMeta.getDelaySend() : 0.0);
            built.setInstrument(instName);
            if (notes != null && !notes.isEmpty()) {
                String gLower = genre != null ? genre.toLowerCase(Locale.ROOT) : "";
                boolean isLofi = gLower.contains("lofi") || gLower.contains("lo-fi");
                boolean isExpressive = isChillGenre(genre) || gLower.contains("r&b");
                double swingPct = isLofi ? 22.0 : (isExpressive ? 8.0 : 0.0);
                double timingJitter = isLofi ? 0.015 : (isExpressive ? 0.010 : 0.004);
                int velJitter = isLofi ? 6 : (isExpressive ? 5 : 4);
                notes = MidiHumanizer.humanize(notes, swingPct, timingJitter, velJitter, Math.abs(trackName.hashCode() * 31L + totalBars), beatsPerBar);
            }
            built.setNotes(notes);
            if (existingMeta != null && existingMeta.getAutomation() != null) {
                built.setAutomation(copyAutomation(existingMeta.getAutomation()));
            }
            if (isChillGenre(genre) && existingIsUnmodifiedDefault) {
                applyChillMixDefaults(trackName, built);
            }
            resultTracks.put(trackName, built);
        }

        return resultTracks;
    }

    /** Soft, dreamy genres that get a spacious piano-led arrangement (rolling arpeggios, airy lead, brushed drums). */
    static boolean isChillGenre(String genre) {
        if (genre == null) return false;
        String g = genre.toLowerCase(Locale.ROOT);
        return g.contains("ballad") || g.contains("acoustic") || g.contains("chill");
    }

    private static void applyChillMixDefaults(String trackName, TrackState t) {
        switch (trackName) {
            case "drums" -> { t.setVolume(0.50); t.setReverbSend(0.10); }
            case "bass" -> { t.setVolume(0.66); t.setReverbSend(0.0); }
            case "harmony" -> { t.setVolume(0.74); t.setReverbSend(0.26); t.setPan(-0.08); }
            default -> { t.setVolume(0.58); t.setReverbSend(0.40); t.setDelaySend(0.20); t.setPan(0.10); }
        }
    }

    /** First scale tone a 7th (b7 or maj7) above the chord root, used to add a lush colour tone; -1 if none. */
    private static int colourTonePc(MusicTheory.ParsedChord parsed, List<Integer> scalePcs) {
        int root = parsed.rootPc();
        int flat7 = Math.floorMod(root + 10, 12);
        int maj7 = Math.floorMod(root + 11, 12);
        boolean minorThird = parsed.pitchClasses().size() > 1
                && Math.floorMod(parsed.pitchClasses().get(1) - root, 12) == 3;
        int first = minorThird ? flat7 : maj7;
        int second = minorThird ? maj7 : flat7;
        if (scalePcs != null && scalePcs.contains(first)) return first;
        if (scalePcs != null && scalePcs.contains(second)) return second;
        return -1;
    }

    private boolean shouldIncludeLead(ProjectConfig cfg, String outputMode) {
        if (cfg.getIncludeLead() != null) {
            return cfg.getIncludeLead();
        }
        if ("beat_prompt".equalsIgnoreCase(cfg.getGenerationMode())
                || Boolean.TRUE.equals(cfg.getEnableLeadKaraoke())) {
            return true;
        }
        if (Boolean.FALSE.equals(cfg.getEnableLeadKaraoke())) {
            return false;
        }
        return "full_song".equals(outputMode);
    }

    private static boolean isDefaultTrackInstrument(String trackName, String inst) {
        if (inst == null || inst.isBlank()) return true;
        for (Map<String, String> preset : GENRE_INSTRUMENTS.values()) {
            if (inst.equals(preset.get(trackName))) {
                return true;
            }
        }
        return false;
    }

    private TrackState copyTrack(TrackState src) {
        if (src == null) return null;
        TrackState t = new TrackState();
        t.setType(src.getType());
        t.setLocked(src.isLocked());
        t.setMute(src.isMute());
        t.setSolo(src.isSolo());
        t.setVolume(src.getVolume());
        t.setPan(src.getPan());
        t.setLowDb(src.getLowDb());
        t.setMidDb(src.getMidDb());
        t.setHighDb(src.getHighDb());
        t.setReverbSend(src.getReverbSend());
        t.setDelaySend(src.getDelaySend());
        t.setInstrument(src.getInstrument());
        if (src.getClips() != null) {
            List<AudioClip> clipsCopy = new ArrayList<>(src.getClips().size());
            for (AudioClip c : src.getClips()) {
                if (c == null) continue;
                AudioClip cc = new AudioClip(c.getId(), c.getSource(), c.getStartBar(), c.getTrimStartSec());
                cc.setTrimEndSec(c.getTrimEndSec());
                cc.setFadeInMs(c.getFadeInMs());
                cc.setFadeOutMs(c.getFadeOutMs());
                cc.setOffsetMs(c.getOffsetMs());
                clipsCopy.add(cc);
            }
            t.setClips(clipsCopy);
        }
        if (src.getNotes() != null) {
            List<MidiNote> notesCopy = new ArrayList<>(src.getNotes().size());
            for (MidiNote n : src.getNotes()) {
                if (n != null) notesCopy.add(n.copy());
            }
            t.setNotes(notesCopy);
        }
        if (src.getAutomation() != null) {
            t.setAutomation(copyAutomation(src.getAutomation()));
        }
        return t;
    }

    private Map<String, List<Map<String, Double>>> copyAutomation(Map<String, List<Map<String, Double>>> src) {
        Map<String, List<Map<String, Double>>> copy = new LinkedHashMap<>();
        for (Map.Entry<String, List<Map<String, Double>>> entry : src.entrySet()) {
            List<Map<String, Double>> pts = new ArrayList<>();
            if (entry.getValue() != null) {
                for (Map<String, Double> pt : entry.getValue()) {
                    if (pt != null) pts.add(new LinkedHashMap<>(pt));
                }
            }
            copy.put(entry.getKey(), pts);
        }
        return copy;
    }

    private Map<String, String> selectInstruments(String genre) {
        String lowered = (genre != null ? genre : "pop").trim().toLowerCase(Locale.ROOT);
        for (Map.Entry<String, Map<String, String>> entry : GENRE_INSTRUMENTS.entrySet()) {
            if (lowered.contains(entry.getKey())) {
                return entry.getValue();
            }
        }
        return GENRE_INSTRUMENTS.get("pop");
    }

    private SongSection sectionForBar(List<SongSection> sections, int barNum) {
        for (SongSection sec : sections) {
            if (sec == null) continue;
            int start = sec.getStartBar();
            int bars = sec.getBars();
            if (barNum >= start && barNum < start + bars) {
                return sec;
            }
        }
        return null;
    }

    private boolean isBridgeSection(SongSection sec) {
        return sec != null && sec.getName() != null
                && sec.getName().toLowerCase(Locale.ROOT).contains("bridge");
    }

    private int bassMidiPitch(int rootPc) {
        int pitch = 36 + Math.floorMod(rootPc, 12);
        if (pitch < 36) pitch += 12;
        return pitch;
    }

    private List<Integer> chordVoicingPitches(List<Integer> chordPcs) {
        int base = 60;
        List<Integer> voicing = new ArrayList<>();
        int limit = Math.min(4, chordPcs.size());
        for (int idx = 0; idx < limit; idx++) {
            int p = base + chordPcs.get(idx);
            if (idx > 0 && p <= voicing.get(voicing.size() - 1)) {
                p += 12;
            }
            while (p > 79) {
                p -= 12;
            }
            voicing.add(p);
        }
        return voicing;
    }

    private String resolveVocalRef(ProjectState projectState) {
        if (projectState.getAudioAssets() == null) {
            return null;
        }
        boolean autotuneEnabled = projectState.getAutotuneSettings() == null
                || projectState.getAutotuneSettings().isEnabled();
        String tuned = projectState.getAudioAssets().getTunedVocalRef();
        String dry = projectState.getAudioAssets().getDryDenoisedRef();
        if (autotuneEnabled && tuned != null && !tuned.isBlank()) {
            return tuned;
        }
        return (dry != null && !dry.isBlank()) ? dry : tuned;
    }

    private String extractArrangementToken(Map<String, Object> guidance, String key, String qaHint,
                                           List<String> knownValues, String defaultValue) {
        Object raw = guidance != null ? guidance.get(key) : null;
        if (raw != null) {
            String token = raw.toString().trim().toLowerCase(Locale.ROOT);
            for (String allowed : knownValues) {
                if (token.contains(allowed)) {
                    return allowed;
                }
            }
        }
        if (qaHint != null && !qaHint.isBlank()) {
            for (String allowed : knownValues) {
                if (qaHint.contains(allowed)) {
                    return allowed;
                }
            }
        }
        return defaultValue;
    }

    private List<MidiNote> generateDrums(int totalBars, int beatsPerBar, List<SongSection> sections, String genre, String drumGroove) {
        List<MidiNote> notes = new ArrayList<>();
        String lowered = genre.toLowerCase(Locale.ROOT);
        boolean isBallad = lowered.contains("ballad") || lowered.contains("acoustic");
        boolean isLofi = lowered.contains("lofi") || lowered.contains("lo-fi");
        boolean isHiphop = lowered.contains("hip-hop") || lowered.contains("r&b") || isLofi;
        boolean isDriving = "driving".equals(drumGroove);
        boolean isSparse = "sparse".equals(drumGroove);
        boolean isHalftime = "halftime".equals(drumGroove);

        for (int barIdx = 0; barIdx < totalBars; barIdx++) {
            int barNum = barIdx + 1;
            SongSection sec = sectionForBar(sections, barNum);
            String secName = sec != null && sec.getName() != null ? sec.getName().toLowerCase(Locale.ROOT) : "";
            double barStart = (double) barIdx * beatsPerBar;
            if (secName.contains("count-in")) {
                for (int b = 0; b < beatsPerBar; b++) {
                    notes.add(new MidiNote(42, barStart + b, 0.15, b == 0 ? 92 : 68, 1.0));
                }
                continue;
            }
            if (secName.equals("tail")) {
                notes.add(new MidiNote(49, barStart, 0.5, 62, 1.0));
                continue;
            }
            boolean isBridge = isBridgeSection(sec);
            double energy = sec != null ? sec.getEnergy() : 0.7;
            if (energy < 0.32 && barIdx == 0) continue;
            double grooveVelFactor = isDriving ? 1.08 : (isSparse ? 0.85 : 1.0);
            double velScale = Math.max(0.50, Math.min(1.08, (energy + 0.15) * grooveVelFactor));

            if (isChillGenre(genre) && beatsPerBar == 4 && !isHalftime && !isDriving) {
                // Spacious brushed groove: piano carries the intro, drums breathe in softly afterwards.
                if (secName.contains("intro")) continue;
                double soft = Math.max(0.55, Math.min(1.0, energy + 0.1));
                boolean sectionStart = sec != null && barNum == sec.getStartBar();
                if (secName.contains("outro")) {
                    if (sectionStart) notes.add(new MidiNote(36, barStart, 0.25, (int) (54 * soft), 1.0));
                    continue;
                }
                if (sectionStart && secName.contains("chorus")) {
                    notes.add(new MidiNote(49, barStart, 0.5, (int) (58 * soft), 1.0));
                }
                notes.add(new MidiNote(36, barStart, 0.25, (int) (66 * soft), 1.0));
                if (!isBridge) {
                    if (energy >= 0.7) notes.add(new MidiNote(36, barStart + 2.5, 0.25, (int) (50 * soft), 1.0));
                    notes.add(new MidiNote(38, barStart + 3.0, 0.25, (int) (46 * soft), 1.0));
                }
                if (energy >= 0.5 && !isSparse) {
                    for (int beat = 0; beat < 4; beat++) {
                        notes.add(new MidiNote(42, barStart + beat, 0.2, (int) ((beat % 2 == 0 ? 36 : 28) * soft), 1.0));
                    }
                }
                continue;
            }

            if (isBridge || isHalftime) {
                boolean isFirstBridgeBar = sec != null && barNum == sec.getStartBar();
                boolean isLastBridgeBar = sec != null && barNum == sec.getStartBar() + sec.getBars() - 1;
                if (isBridge && isFirstBridgeBar) {
                    notes.add(new MidiNote(49, barStart, 0.5, (int) (96 * velScale), 1.0));
                }
                // Half-time groove with ride cymbal & turnaround fill
                notes.add(new MidiNote(36, barStart, 0.25, (int) (96 * velScale), 1.0));
                if (beatsPerBar == 6) {
                    notes.add(new MidiNote(38, barStart + 3.0, 0.25, (int) (90 * velScale), 1.0));
                } else if (beatsPerBar >= 4) {
                    notes.add(new MidiNote(36, barStart + 2.5, 0.25, (int) (88 * velScale), 1.0));
                    notes.add(new MidiNote(38, barStart + 2.0, 0.25, (int) (92 * velScale), 1.0));
                } else if (beatsPerBar >= 2) {
                    notes.add(new MidiNote(38, barStart + 1.0, 0.25, (int) (86 * velScale), 1.0));
                }
                if (!isSparse) {
                    for (int beat = 0; beat < beatsPerBar; beat++) {
                        notes.add(new MidiNote(51, barStart + beat, 0.3, (int) (74 * velScale), 1.0));
                    }
                }
                if (isBridge && isLastBridgeBar && beatsPerBar >= 4) {
                    double fillPos = beatsPerBar == 6 ? 4.5 : 3.0;
                    notes.add(new MidiNote(38, barStart + fillPos, 0.25, (int) (95 * velScale), 1.0));
                    notes.add(new MidiNote(38, barStart + fillPos + 0.5, 0.25, (int) (104 * velScale), 1.0));
                }
                continue;
            }

            if (isDriving && sec != null && barNum == sec.getStartBar()) {
                notes.add(new MidiNote(49, barStart, 0.5, Math.min(118, (int) (98 * velScale)), 1.0));
            }

            if (beatsPerBar == 6) {
                notes.add(new MidiNote(36, barStart, 0.25, Math.min(120, (int) (104 * velScale)), 1.0));
                if (!isSparse) {
                    notes.add(new MidiNote(36, barStart + 2.5, 0.25, Math.min(115, (int) (88 * velScale)), 1.0));
                }
                notes.add(new MidiNote(38, barStart + 3.0, 0.25, Math.min(118, (int) ((isBallad ? 80 : 96) * velScale)), 1.0));
                if (energy >= (isDriving ? 0.35 : 0.45)) {
                    for (int beat = 0; beat < 6; beat++) {
                        if (isSparse && beat % 3 != 0) continue;
                        notes.add(new MidiNote(42, barStart + beat, 0.2, Math.min(110, (int) ((beat % 3 == 0 ? 82 : 62) * velScale)), 1.0));
                    }
                }
                continue;
            }

            for (int beat = 0; beat < beatsPerBar; beat++) {
                double t = barStart + beat;
                if (beat == 0) {
                    notes.add(new MidiNote(36, t, 0.25, Math.min(120, (int) (105 * velScale)), 1.0));
                } else if (isLofi && beat == 1) {
                    notes.add(new MidiNote(36, t + 0.75, 0.25, Math.min(110, (int) (84 * velScale)), 1.0));
                } else if (beat == 2 && !isHiphop && !isSparse) {
                    notes.add(new MidiNote(36, t, 0.25, Math.min(118, (int) (95 * velScale)), 1.0));
                } else if (beat == 2 && isHiphop) {
                    notes.add(new MidiNote(36, t + 0.5, 0.25, Math.min(118, (int) ((isLofi ? 92 : 98) * velScale)), 1.0));
                }

                if (beat == 1 || beat == 3 || (beatsPerBar == 3 && beat == 2)) {
                    int snareVel = Math.min(118, (int) ((isBallad ? 78 : isLofi ? 90 : 96) * velScale));
                    notes.add(new MidiNote(38, t, 0.25, snareVel, 1.0));
                }

                if (energy >= (isDriving ? 0.35 : 0.45)) {
                    notes.add(new MidiNote(42, t, 0.2, Math.min(110, (int) ((isLofi ? 66 : 72) * velScale)), 1.0));
                    if ((!isBallad && !isSparse) || isDriving) {
                        double hatOffset = isLofi ? 0.55 : 0.5;
                        notes.add(new MidiNote(42, t + hatOffset, 0.2, Math.min(105, (int) ((isLofi ? 58 : 62) * velScale)), 1.0));
                    }
                }
            }
        }
        if (!isSparse && totalBars >= 4) {
            notes = MidiHumanizer.addSectionTurnaroundFills(notes, sections, beatsPerBar, genre);
        }
        return notes;
    }

    private List<MidiNote> generateBass(int totalBars, int beatsPerBar, Map<Integer, String> chordByBar,
                                        List<SongSection> sections, String genre, String bassPattern) {
        List<MidiNote> notes = new ArrayList<>();
        boolean isEdm = genre.toLowerCase(Locale.ROOT).contains("edm");

        for (int barIdx = 0; barIdx < totalBars; barIdx++) {
            int barNum = barIdx + 1;
            SongSection sec = sectionForBar(sections, barNum);
            String secName = sec != null && sec.getName() != null ? sec.getName().toLowerCase(Locale.ROOT) : "";
            if (secName.contains("count-in")) continue;
            boolean isBridge = isBridgeSection(sec);
            double energy = sec != null ? sec.getEnergy() : 0.7;
            String symbol = chordByBar.getOrDefault(barNum, "C");
            MusicTheory.ParsedChord parsed = MusicTheory.parseChordSymbol(symbol);
            int rootPitch = bassMidiPitch(parsed.rootPc());
            int thirdPc = parsed.pitchClasses().size() >= 2
                    ? parsed.pitchClasses().get(1) : (parsed.rootPc() + 4) % 12;
            int thirdPitch = bassMidiPitch(thirdPc);
            int fifthPc = parsed.pitchClasses().size() >= 3
                    ? parsed.pitchClasses().get(2) : (parsed.rootPc() + 7) % 12;
            int fifthPitch = bassMidiPitch(fifthPc);
            double barStart = (double) barIdx * beatsPerBar;
            int vel = (int) Math.max(65, Math.min(110, 75 + energy * 30));

            if (secName.equals("tail")) {
                notes.add(new MidiNote(rootPitch, barStart, Math.min(2.0, beatsPerBar), Math.max(55, vel - 16), 1.0));
                continue;
            }
            if (isBridge && beatsPerBar >= 4) {
                // Sustained melodic pedal + chord-tone walk in Bridge
                notes.add(new MidiNote(rootPitch, barStart, 2.0, vel - 4, 1.0));
                notes.add(new MidiNote(thirdPitch, barStart + 2.0, 1.0, vel - 2, 1.0));
                notes.add(new MidiNote(fifthPitch, barStart + 3.0, Math.max(1.0, beatsPerBar - 3.0), Math.min(112, vel + 4), 1.0));
            } else if (isChillGenre(genre) && beatsPerBar == 4) {
                // Warm, sustained roots with a gentle fifth: supports the piano without crowding the vocal.
                int soft = Math.min(vel, 82);
                if (secName.contains("intro") || secName.contains("outro") || energy < 0.45) {
                    notes.add(new MidiNote(rootPitch, barStart, 4.0, Math.max(50, soft - 16), 1.0));
                } else if (energy >= 0.8) {
                    notes.add(new MidiNote(rootPitch, barStart, 1.5, soft, 1.0));
                    notes.add(new MidiNote(rootPitch, barStart + 1.5, 1.0, soft - 12, 1.0));
                    notes.add(new MidiNote(fifthPitch, barStart + 2.5, 1.5, soft - 8, 1.0));
                } else {
                    notes.add(new MidiNote(rootPitch, barStart, 2.5, soft - 4, 1.0));
                    notes.add(new MidiNote(fifthPitch, barStart + 2.5, 1.5, soft - 14, 1.0));
                }
            } else if ("octave".equals(bassPattern)) {
                int steps = beatsPerBar * 2;
                for (int step = 0; step < steps; step++) {
                    int pitch = (step % 2 == 0) ? rootPitch : Math.min(60, rootPitch + 12);
                    notes.add(new MidiNote(pitch, barStart + step * 0.5, 0.42, step % 2 == 0 ? vel : vel - 6, 1.0));
                }
            } else if ("walking".equals(bassPattern)) {
                int[] walk = {rootPitch, thirdPitch, fifthPitch, Math.min(60, rootPitch + 12)};
                for (int beat = 0; beat < beatsPerBar; beat++) {
                    notes.add(new MidiNote(walk[beat % walk.length], barStart + beat, 0.9, vel - 2, 1.0));
                }
            } else if ("syncopated".equals(bassPattern)) {
                notes.add(new MidiNote(rootPitch, barStart, 1.25, vel, 1.0));
                if (beatsPerBar >= 4) {
                    notes.add(new MidiNote(fifthPitch, barStart + 1.5, 0.75, vel - 4, 1.0));
                    notes.add(new MidiNote(rootPitch, barStart + 2.5, 0.75, vel - 2, 1.0));
                    notes.add(new MidiNote(thirdPitch, barStart + 3.5, Math.max(0.5, beatsPerBar - 3.5), vel - 6, 1.0));
                } else {
                    notes.add(new MidiNote(fifthPitch, barStart + 1.5, Math.max(0.5, beatsPerBar - 1.5), vel - 4, 1.0));
                }
            } else if (beatsPerBar == 6 && energy >= 0.4) {
                notes.add(new MidiNote(rootPitch, barStart, 2.5, vel, 1.0));
                notes.add(new MidiNote(rootPitch, barStart + 3.0, 1.5, vel - 4, 1.0));
                notes.add(new MidiNote(fifthPitch, barStart + 5.0, 1.0, vel - 8, 1.0));
            } else if (isEdm && energy >= 0.6) {
                for (int step = 0; step < beatsPerBar * 2; step++) {
                    notes.add(new MidiNote(rootPitch, barStart + step * 0.5, 0.4, vel, 1.0));
                }
            } else if (beatsPerBar >= 4 && energy >= 0.5) {
                notes.add(new MidiNote(rootPitch, barStart, 1.5, vel, 1.0));
                notes.add(new MidiNote(rootPitch, barStart + 1.5, 0.5, vel - 8, 1.0));
                notes.add(new MidiNote(fifthPitch, barStart + 2.0, 1.5, vel - 4, 1.0));
                notes.add(new MidiNote(rootPitch, barStart + 3.5, 0.5, vel - 10, 1.0));
            } else {
                notes.add(new MidiNote(rootPitch, barStart, beatsPerBar, vel, 1.0));
            }
        }
        return notes;
    }

    private List<MidiNote> generateHarmony(int totalBars, int beatsPerBar, Map<Integer, String> chordByBar,
                                           List<SongSection> sections, String genre, String harmonyStyle,
                                           List<Integer> scalePcs) {
        List<MidiNote> notes = new ArrayList<>();
        boolean isBallad = genre.toLowerCase(Locale.ROOT).contains("ballad")
                || genre.toLowerCase(Locale.ROOT).contains("acoustic");
        boolean chill = isChillGenre(genre) && beatsPerBar == 4;

        for (int barIdx = 0; barIdx < totalBars; barIdx++) {
            int barNum = barIdx + 1;
            SongSection sec = sectionForBar(sections, barNum);
            String secName = sec != null && sec.getName() != null ? sec.getName().toLowerCase(Locale.ROOT) : "";
            if (secName.contains("count-in")) continue;
            boolean isBridge = isBridgeSection(sec);
            double energy = sec != null ? sec.getEnergy() : 0.7;
            String symbol = chordByBar.getOrDefault(barNum, "C");
            MusicTheory.ParsedChord parsed = MusicTheory.parseChordSymbol(symbol);
            List<Integer> voicing = chordVoicingPitches(parsed.pitchClasses());
            double barStart = (double) barIdx * beatsPerBar;
            int vel = (int) Math.max(55, Math.min(95, 58 + energy * 32));

            if (secName.equals("tail")) {
                for (int pitch : voicing) {
                    notes.add(new MidiNote(pitch, barStart, Math.min(2.0, beatsPerBar), Math.max(48, vel - 14), 1.0));
                }
                continue;
            }
            if (chill && !voicing.isEmpty() && !"stabs".equals(harmonyStyle)) {
                addDreamyPianoBar(notes, voicing, parsed, scalePcs, barStart, energy);
                continue;
            }
            if (isBridge || "arpeggio".equals(harmonyStyle)) {
                // Contrasting arpeggiated texture + low pad root
                if (!voicing.isEmpty()) {
                    notes.add(new MidiNote(voicing.get(0), barStart, beatsPerBar, Math.max(52, vel - 8), 1.0));
                    for (int beat = 0; beat < beatsPerBar; beat++) {
                        int arpPitch = voicing.get(beat % voicing.size()) + (beat == beatsPerBar - 1 ? 12 : 0);
                        while (arpPitch > 84) arpPitch -= 12;
                        notes.add(new MidiNote(arpPitch, barStart + beat, 0.85, vel, 1.0));
                    }
                }
            } else if ("sustained".equals(harmonyStyle) || (!"stabs".equals(harmonyStyle) && (isBallad || energy < 0.5))) {
                for (int pitch : voicing) {
                    notes.add(new MidiNote(pitch, barStart, beatsPerBar, vel, 1.0));
                }
            } else if ("stabs".equals(harmonyStyle)) {
                double[] stabBeats = beatsPerBar == 6 ? new double[]{0.0, 3.0}
                        : (beatsPerBar >= 4 ? new double[]{0.0, 1.5, 3.0} : new double[]{0.0, 2.0});
                for (double sb : stabBeats) {
                    if (sb >= beatsPerBar) continue;
                    for (int pitch : voicing) {
                        notes.add(new MidiNote(pitch, barStart + sb, Math.min(0.45, beatsPerBar - sb), Math.min(100, vel + 6), 1.0));
                    }
                }
            } else {
                int[] hitBeats = beatsPerBar == 6 ? new int[]{0, 3}
                        : ((energy >= 0.8 && beatsPerBar >= 4)
                        ? new int[]{0, 1, 2, 3}
                        : (beatsPerBar >= 4 ? new int[]{0, 2} : new int[]{0}));
                double dur = hitBeats.length <= 2 ? (beatsPerBar == 6 ? 2.5 : 1.75) : 0.85;
                for (int beat : hitBeats) {
                    for (int pitch : voicing) {
                        notes.add(new MidiNote(pitch, barStart + beat, Math.min(dur, beatsPerBar - beat), vel, 1.0));
                    }
                }
            }
        }
        return notes;
    }

    /**
     * One bar of dreamy piano: a long low root pedal plus a rolling arpeggio (with a 7th colour tone);
     * sparse quarter-note arpeggio in quiet sections, flowing eighths when energy rises, and a
     * shimmering high octave on top in Chorus.
     */
    private void addDreamyPianoBar(List<MidiNote> notes, List<Integer> voicing, MusicTheory.ParsedChord parsed,
                                   List<Integer> scalePcs, double barStart, double energy) {
        List<Integer> v = new ArrayList<>(voicing);
        if (v.size() < 4) {
            int colour = colourTonePc(parsed, scalePcs);
            if (colour >= 0) {
                int p = 60 + colour;
                while (p <= v.get(v.size() - 1)) p += 12;
                while (p > 86) p -= 12;
                v.add(p);
            }
        }
        int base = (int) Math.max(46, Math.min(86, 50 + energy * 26));
        int rootLow = 48 + Math.floorMod(parsed.rootPc(), 12);
        notes.add(new MidiNote(rootLow, barStart, 4.0, Math.max(40, base - 14), 1.0));

        if (energy < 0.45) {
            int[] pat = {0, 1, 2, 1};
            for (int i = 0; i < 4; i++) {
                notes.add(new MidiNote(v.get(pat[i] % v.size()), barStart + i, 1.9,
                        Math.max(40, base - 8 + (i == 0 ? 4 : 0)), 1.0));
            }
        } else {
            int[] pat = {0, 1, 2, 3, 2, 3, 2, 1};
            for (int i = 0; i < 8; i++) {
                int accent = (i % 4 == 0) ? 7 : (i % 2 == 0 ? 2 : -4);
                notes.add(new MidiNote(v.get(pat[i] % v.size()), barStart + i * 0.5, 1.4,
                        Math.max(40, Math.min(100, base - 6 + accent)), 1.0));
            }
        }
        if (energy >= 0.85) {
            int top = v.get(Math.min(2, v.size() - 1)) + 12;
            while (top > 91) top -= 12;
            notes.add(new MidiNote(top, barStart, 2.0, Math.max(40, base - 12), 1.0));
            int top2 = v.get(0) + 12;
            while (top2 > 91) top2 -= 12;
            notes.add(new MidiNote(top2, barStart + 2.0, 2.0, Math.max(40, base - 16), 1.0));
        }
    }

    private List<MidiNote> generateLead(int totalBars, int beatsPerBar, Map<Integer, String> chordByBar,
                                        List<SongSection> sections, List<MidiNote> melodyNotes, List<Integer> scalePcs,
                                        String genre) {
        boolean hasMotif = sections.stream().anyMatch(s -> s != null && s.isHasUserMotif())
                && melodyNotes != null && !melodyNotes.isEmpty();
        if (isChillGenre(genre) && beatsPerBar == 4 && !hasMotif) {
            return generateDreamyLead(totalBars, chordByBar, sections, scalePcs);
        }
        return generateLead(totalBars, beatsPerBar, chordByBar, sections, melodyNotes, scalePcs);
    }

    private static int airyPitch(int pitch, List<Integer> scalePcs) {
        int p = MusicTheory.snapPitchToScale(pitch, scalePcs);
        while (p > 88) p -= 12;
        while (p < 67) p += 12;
        return p;
    }

    /** Airy, floating lead: gentle call-and-response in Verse, rising steps in Pre-Chorus, long soaring notes in Chorus. */
    private List<MidiNote> generateDreamyLead(int totalBars, Map<Integer, String> chordByBar,
                                              List<SongSection> sections, List<Integer> scalePcs) {
        List<MidiNote> notes = new ArrayList<>();
        for (int barIdx = 0; barIdx < totalBars; barIdx++) {
            int barNum = barIdx + 1;
            SongSection sec = sectionForBar(sections, barNum);
            if (sec == null) continue;
            String name = sec.getName() != null ? sec.getName().toLowerCase(Locale.ROOT) : "";
            if (name.contains("count-in") || name.equals("tail")) continue;
            int k = barNum - sec.getStartBar();
            boolean lastBar = k == sec.getBars() - 1;
            double energy = sec.getEnergy();
            double bs = barIdx * 4.0;

            MusicTheory.ParsedChord parsed = MusicTheory.parseChordSymbol(chordByBar.getOrDefault(barNum, "C"));
            List<Integer> pcs = parsed.pitchClasses();
            int p1 = pcs.isEmpty() ? parsed.rootPc() : pcs.get(0);
            int p2 = pcs.size() > 1 ? pcs.get(1) : p1;
            int p3 = pcs.size() > 2 ? pcs.get(2) : p1;
            int third = airyPitch(72 + p2, scalePcs);
            int fifth = airyPitch(72 + p3, scalePcs);
            int root = airyPitch(72 + p1, scalePcs);
            int vel = (int) Math.max(44, Math.min(86, 46 + energy * 34));

            if (name.contains("intro")) {
                if (k >= sec.getBars() - 2) {
                    notes.add(new MidiNote(k == sec.getBars() - 1 ? fifth : third, bs, 3.8, 50, 1.0));
                }
            } else if (name.contains("outro")) {
                if (k == 0) notes.add(new MidiNote(fifth, bs, 4.0, 52, 1.0));
                else if (k == 1) notes.add(new MidiNote(third, bs, 4.0, 44, 1.0));
            } else if (name.contains("bridge")) {
                notes.add(new MidiNote(airyPitch(root + 7, scalePcs), bs, 2.0, vel, 1.0));
                notes.add(new MidiNote(airyPitch(third + 5, scalePcs), bs + 2.0, 1.75, vel - 4, 1.0));
            } else if (name.contains("pre-chorus")) {
                int[] steps = {0, 2, 4, 7};
                int lift = k * 2;
                for (int i = 0; i < 4; i++) {
                    int p = airyPitch(root + steps[i] + lift, scalePcs);
                    notes.add(new MidiNote(p, bs + i, lastBar && i == 3 ? 1.0 : 0.9, Math.min(90, vel - 6 + k * 3), 1.0));
                }
            } else if (name.contains("chorus")) {
                if (k % 2 == 0) {
                    notes.add(new MidiNote(airyPitch(root + 12, scalePcs), bs, 2.5, vel, 1.0));
                    notes.add(new MidiNote(airyPitch(third + 12, scalePcs), bs + 2.5, 0.75, vel - 8, 1.0));
                    notes.add(new MidiNote(airyPitch(fifth + 12, scalePcs), bs + 3.25, 0.75, vel - 10, 1.0));
                } else {
                    notes.add(new MidiNote(airyPitch(fifth + 12, scalePcs), bs, 1.5, vel, 1.0));
                    notes.add(new MidiNote(airyPitch(third + 12, scalePcs), bs + 1.5, 0.5, vel - 8, 1.0));
                    notes.add(new MidiNote(airyPitch(root + 12, scalePcs), bs + 2.0, 2.0, vel - 4, 1.0));
                }
            } else {
                // Verse: soft call-and-response, leaving space for the vocal.
                int soft = Math.max(44, vel - 10);
                if (k % 2 == 0) {
                    notes.add(new MidiNote(third, bs, 2.0, soft, 1.0));
                    notes.add(new MidiNote(fifth, bs + 2.0, 1.0, soft - 4, 1.0));
                    notes.add(new MidiNote(airyPitch(fifth - 2, scalePcs), bs + 3.0, 1.0, soft - 8, 1.0));
                } else {
                    notes.add(new MidiNote(root, bs + 2.0, 2.0, soft - 6, 1.0));
                }
            }
        }
        return notes;
    }

    private List<MidiNote> generateLead(int totalBars, int beatsPerBar, Map<Integer, String> chordByBar,
                                        List<SongSection> sections, List<MidiNote> melodyNotes, List<Integer> scalePcs) {
        List<MidiNote> notes = new ArrayList<>();
        double totalBeats = (double) totalBars * beatsPerBar;
        List<SongSection> motifSections = sections.stream().filter(s -> s != null && s.isHasUserMotif()).toList();

        if (!motifSections.isEmpty() && melodyNotes != null && !melodyNotes.isEmpty()) {
            double minStart = Double.MAX_VALUE;
            for (MidiNote n : melodyNotes) {
                if (n != null) {
                    minStart = Math.min(minStart, n.getStartBeat());
                }
            }
            for (SongSection motifSec : motifSections) {
                double motifStartBeat = (motifSec.getStartBar() - 1) * (double) beatsPerBar;
                double motifLenBeats = Math.max(1.0, motifSec.getBars() * (double) beatsPerBar);
                double motifEndBeat = motifStartBeat + motifLenBeats;
                boolean alreadyShifted = motifStartBeat > 0.0 && minStart >= motifStartBeat && minStart < motifEndBeat;
                for (MidiNote n : melodyNotes) {
                    if (n == null) continue;
                    double relBeat = alreadyShifted ? (n.getStartBeat() - motifStartBeat) : n.getStartBeat();
                    if (relBeat < 0.0 || relBeat >= motifLenBeats) continue;
                    double shiftedStart = motifStartBeat + relBeat;
                    if (shiftedStart < totalBeats) {
                        double maxDur = Math.min(n.getDuration(), totalBeats - shiftedStart);
                        if (maxDur >= 0.125) {
                            notes.add(new MidiNote(n.getPitch(),
                                    Math.round(shiftedStart * 10000.0) / 10000.0,
                                    Math.round(maxDur * 10000.0) / 10000.0,
                                    n.getVelocity(), 1.0));
                        }
                    }
                }
            }
            // Add contrasting counter-melody in Bridge sections
            for (SongSection sec : sections) {
                if (isBridgeSection(sec) && !sec.isHasUserMotif()) {
                    for (int offset = 0; offset < sec.getBars(); offset++) {
                        int barNum = sec.getStartBar() + offset;
                        if (barNum < 1 || barNum > totalBars) continue;
                        String symbol = chordByBar.getOrDefault(barNum, "C");
                        MusicTheory.ParsedChord parsed = MusicTheory.parseChordSymbol(symbol);
                        int pc1 = parsed.pitchClasses().size() > 1 ? parsed.pitchClasses().get(1) : parsed.rootPc();
                        int pc2 = parsed.pitchClasses().size() > 2 ? parsed.pitchClasses().get(2) : pc1;
                        double barStart = (barNum - 1) * (double) beatsPerBar;
                        notes.add(new MidiNote(72 + pc1, barStart, Math.min(2.0, beatsPerBar), 80, 1.0));
                        if (beatsPerBar >= 4) {
                            notes.add(new MidiNote(72 + pc2, barStart + 2.0, 1.75, 84, 1.0));
                        }
                    }
                }
            }
        } else {
            // Musical full-song Lead motif across Chorus hooks, Pre-Chorus rises, and Bridge counter-melodies
            for (int barIdx = 0; barIdx < totalBars; barIdx++) {
                int barNum = barIdx + 1;
                SongSection sec = sectionForBar(sections, barNum);
                String secName = sec != null && sec.getName() != null ? sec.getName().toLowerCase(Locale.ROOT) : "";
                if (secName.contains("intro") || secName.contains("outro") || secName.contains("count-in") || secName.equals("tail")) {
                    continue;
                }
                double energy = sec != null ? sec.getEnergy() : 0.7;
                if (energy < 0.45) continue;
                boolean isHook = sec != null && (sec.isHasUserMotif() || secName.contains("chorus") || secName.contains("bridge"));
                if (!isHook && barIdx % 2 == 1) continue;

                String symbol = chordByBar.getOrDefault(barNum, "C");
                MusicTheory.ParsedChord parsed = MusicTheory.parseChordSymbol(symbol);
                List<Integer> chordPcs = parsed.pitchClasses();
                int p1 = chordPcs.isEmpty() ? 0 : chordPcs.get(0);
                int p2 = chordPcs.size() > 1 ? chordPcs.get(1) : p1;
                int p3 = chordPcs.size() > 2 ? chordPcs.get(2) : p1;
                int leadAnchor = 72 + p1;
                while (leadAnchor > 84) leadAnchor -= 12;
                int vel = (int) Math.max(66, Math.min(98, 66 + energy * 30));
                double barStart = (double) barIdx * beatsPerBar;

                if (beatsPerBar >= 4 && isHook) {
                    notes.add(new MidiNote(MusicTheory.snapPitchToScale(72 + p2, scalePcs), barStart, 1.25, vel, 1.0));
                    notes.add(new MidiNote(MusicTheory.snapPitchToScale(72 + p3, scalePcs), barStart + 1.5, 0.75, Math.max(60, vel - 6), 1.0));
                    notes.add(new MidiNote(MusicTheory.snapPitchToScale(leadAnchor + 12, scalePcs), barStart + 2.5, 1.0, Math.min(104, vel + 4), 1.0));
                } else {
                    notes.add(new MidiNote(MusicTheory.snapPitchToScale(72 + p2, scalePcs), barStart, Math.min(2.0, beatsPerBar), vel - 4, 1.0));
                }
            }
        }
        return notes;
    }
}
