package com.aimusic.studio.agents;

import com.aimusic.studio.model.MidiNote;
import com.aimusic.studio.model.ProjectState;
import com.aimusic.studio.model.SongSection;
import com.aimusic.studio.model.TrackState;
import com.aimusic.studio.store.ProjectStateStore;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

class ChillArrangementTests {

    private final ObjectMapper objectMapper = new ObjectMapper();

    private ProjectState generateChill(String genre) {
        LlmAdapter adapter = new LlmAdapter("", "", "mock", objectMapper);
        ProjectStateStore store = new ProjectStateStore(objectMapper, 3600, 3600, true);
        AgentOrchestrator orch = new AgentOrchestrator(
                new ComposerAgent(adapter), new ArrangerAgent(adapter), new CoachLyricistAgent(adapter),
                new QaReviewerAgent(adapter), store, objectMapper, 60.0, 2);

        ProjectState input = ProjectState.createDefault("proj_chill_" + genre, "Chill Piano");
        input.getAnalysis().setBpm(88.0);
        input.getAnalysis().setDetectedKey("A");
        input.getAnalysis().setDetectedScale("minor");
        input.getAnalysis().setRawMelodyMidi(List.of());
        input.getConfig().setGenre(genre);
        input.getConfig().setMood("Warm");
        input.getConfig().setOutputMode("full_song");
        input.getConfig().setStructurePreset("extended");
        input.getConfig().setMelodyMode("enhance");
        input.getConfig().setGenerationMode("beat_prompt");
        input.getConfig().setEnableLeadKaraoke(false);
        input.getConfig().setIncludeLead(true);
        return orch.runGenerate(input, null, "job_chill_" + genre, null, null, null, 60.0);
    }

    private static boolean overlapsSection(MidiNote n, SongSection s) {
        double start = (s.getStartBar() - 1) * 4.0;
        double end = start + s.getBars() * 4.0;
        return n.getStartBeat() >= start && n.getStartBeat() < end;
    }

    @Test
    void balladBecomesSpaciousPianoWithAiryFluteLead() {
        ProjectState result = generateChill("Ballad");
        TrackState harmony = result.getTracks().get("harmony");
        TrackState lead = result.getTracks().get("lead");
        TrackState drums = result.getTracks().get("drums");
        TrackState bass = result.getTracks().get("bass");

        assertEquals("grand_piano", harmony.getInstrument());
        assertEquals("flute", lead.getInstrument());

        // Piano plays a rolling arpeggio (many short-spaced notes), not just block chords.
        assertTrue(harmony.getNotes().size() > 60 * 8, "expected rolling piano arpeggio, got " + harmony.getNotes().size());
        // Soft dynamics: no harsh piano hits.
        assertTrue(harmony.getNotes().stream().allMatch(n -> n.getVelocity() <= 100));

        // Dreamy lead has real melodic content in verse and chorus but stays out of most of the intro.
        assertFalse(lead.getNotes().isEmpty());
        SongSection intro = result.getSongStructure().getSections().get(0);
        long introLead = lead.getNotes().stream().filter(n -> overlapsSection(n, intro)).count();
        assertTrue(introLead <= 2, "intro lead should only pick up at the end, got " + introLead);
        assertTrue(lead.getNotes().stream().allMatch(n -> n.getPitch() >= 60 && n.getPitch() <= 91));

        // Drums are brushed and quiet; bass holds long warm roots.
        assertTrue(drums.getNotes().stream().allMatch(n -> n.getVelocity() <= 80),
                "chill drums must stay soft");
        assertTrue(drums.getNotes().stream().noneMatch(n -> overlapsSection(n, intro)),
                "piano should carry the intro alone");
        assertTrue(bass.getNotes().stream().mapToDouble(MidiNote::getDuration).max().orElse(0) >= 2.5);

        // Spacious default mix with reverb on piano and lead.
        assertTrue(harmony.getReverbSend() > 0.0);
        assertTrue(lead.getReverbSend() > 0.0);
        assertTrue(drums.getVolume() < 0.6);
    }

    @Test
    void chillGenreUsesDreamyInstrumentSet() {
        ProjectState result = generateChill("Chill");
        assertEquals("grand_piano", result.getTracks().get("harmony").getInstrument());
        assertEquals("flute", result.getTracks().get("lead").getInstrument());
        assertEquals("warm_sub_bass", result.getTracks().get("bass").getInstrument());
    }
}
