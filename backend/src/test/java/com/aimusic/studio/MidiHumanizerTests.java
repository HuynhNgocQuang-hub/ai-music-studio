package com.aimusic.studio;

import com.aimusic.studio.agents.MidiHumanizer;
import com.aimusic.studio.model.ChordEvent;
import com.aimusic.studio.model.MidiNote;
import com.aimusic.studio.model.ProjectState;
import com.aimusic.studio.model.SongSection;
import com.aimusic.studio.model.TrackState;
import com.aimusic.studio.store.ProjectStateStore;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

import java.util.List;

import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest
@AutoConfigureMockMvc
class MidiHumanizerTests {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ProjectStateStore store;

    @Test
    void humanizeAppliesSwingAndDeterministicVelocity() {
        List<MidiNote> src = List.of(
                new MidiNote(60, 0.0, 0.5, 90, 1.0),
                new MidiNote(64, 0.5, 0.5, 90, 1.0)
        );
        List<MidiNote> out = MidiHumanizer.humanize(src, 35.0, 0.01, 6, 42L);
        assertEquals(2, out.size());
        assertTrue(out.get(1).getStartBeat() > 0.52, "Off-beat note should swing forward");
        assertTrue(out.get(0).getVelocity() >= 84 && out.get(0).getVelocity() <= 96);
    }

    @Test
    void drop2RevoicingDropsSecondHighestNoteOctave() {
        List<MidiNote> chord = List.of(
                new MidiNote(60, 0.0, 2.0, 80, 1.0),
                new MidiNote(64, 0.0, 2.0, 80, 1.0),
                new MidiNote(67, 0.0, 2.0, 80, 1.0),
                new MidiNote(71, 0.0, 2.0, 80, 1.0)
        );
        List<MidiNote> drop2 = MidiHumanizer.revoiceChords(chord, "drop2");
        assertEquals(4, drop2.size());
        // 67 should be dropped to 55
        assertEquals(55, drop2.get(0).getPitch());
    }

    @Test
    void arpeggiatorAndDrumFillsGenerateExpectedNotes() {
        List<ChordEvent> chords = List.of(new ChordEvent(1, 1.0, "Am", 4));
        List<MidiNote> arp = MidiHumanizer.arpeggiateChords(chords, 2, 4, "broken_chill", 0.5);
        assertEquals(16, arp.size());

        List<SongSection> secs = List.of(
                new SongSection("Verse 1", 1, 4, 0.6, true),
                new SongSection("Chorus", 5, 4, 0.85, true)
        );
        List<MidiNote> drums = MidiHumanizer.addSectionTurnaroundFills(List.of(), secs, 4, "Pop");
        assertEquals(3, drums.size());
        assertTrue(drums.stream().allMatch(n -> n.getStartBeat() >= 15.0 && n.getStartBeat() < 16.0));
    }

    @Test
    void midiTransformEndpointTransformsAndRejectsLockedTrack() throws Exception {
        ProjectState state = ProjectState.createDefault("proj_midi_11a", "Phase 11A Test");
        state.getTracks().get("harmony").setNotes(List.of(
                new MidiNote(60, 0.0, 2.0, 80, 1.0),
                new MidiNote(64, 0.0, 2.0, 80, 1.0),
                new MidiNote(67, 0.0, 2.0, 80, 1.0)
        ));
        state.getTracks().get("drums").setLocked(true);
        store.saveProject(state);

        mockMvc.perform(post("/api/studio/midi-transform")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"project_id":"proj_midi_11a","track_id":"harmony","operation":"revoice","voicing_style":"drop2"}
                                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.operation").value("revoice"))
                .andExpect(jsonPath("$.note_count").value(3));

        mockMvc.perform(post("/api/studio/midi-transform")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"project_id":"proj_midi_11a","track_id":"drums","operation":"drum_fill"}
                                """))
                .andExpect(status().isBadRequest());
    }
}
