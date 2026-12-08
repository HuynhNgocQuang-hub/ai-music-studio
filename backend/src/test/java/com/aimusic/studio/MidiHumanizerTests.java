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

import java.util.Arrays;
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
    void turnaroundFillsSupportThreeFourAndSixEightWithoutDuplication() {
        List<SongSection> secs = List.of(
                new SongSection("Verse 1", 1, 4, 0.6, true),
                new SongSection("Chorus", 5, 4, 0.85, true)
        );

        List<MidiNote> fills34 = MidiHumanizer.addSectionTurnaroundFills(List.of(), secs, 3, "Pop");
        assertEquals(3, fills34.size());
        assertTrue(fills34.stream().allMatch(n -> n.getStartBeat() >= 11.0 && n.getStartBeat() < 12.0));
        assertEquals(3, MidiHumanizer.addSectionTurnaroundFills(fills34, secs, 3, "Pop").size());

        List<MidiNote> fills68 = MidiHumanizer.addSectionTurnaroundFills(List.of(), secs, 6, "Pop");
        assertEquals(3, fills68.size());
        assertTrue(fills68.stream().allMatch(n -> n.getStartBeat() >= 22.5 && n.getStartBeat() < 24.0));
        assertEquals(3, MidiHumanizer.addSectionTurnaroundFills(fills68, secs, 6, "Pop").size());
    }

    @Test
    void revoiceOpenAndOctaveShiftsSortAndClampPreservingPitchClass() {
        List<MidiNote> openSrc = List.of(
                new MidiNote(67, 0.0, 2.0, 80, 1.0),
                new MidiNote(60, 0.0, 2.0, 80, 1.0),
                new MidiNote(64, 0.0, 2.0, 80, 1.0)
        );
        List<MidiNote> openOut = MidiHumanizer.revoiceChords(openSrc, "open");
        assertEquals(List.of(60, 67, 76), openOut.stream().map(MidiNote::getPitch).toList());

        List<MidiNote> openHigh = List.of(
                new MidiNote(84, 0.0, 1.0, 80, 1.0),
                new MidiNote(88, 0.0, 1.0, 80, 1.0),
                new MidiNote(92, 0.0, 1.0, 80, 1.0)
        );
        List<MidiNote> openHighOut = MidiHumanizer.revoiceChords(openHigh, "open");
        assertEquals(List.of(84, 88, 92), openHighOut.stream().map(MidiNote::getPitch).toList());

        List<MidiNote> upSrc = List.of(
                new MidiNote(60, 1.0, 1.0, 80, 1.0),
                new MidiNote(90, 0.0, 1.0, 80, 1.0)
        );
        List<MidiNote> upOut = MidiHumanizer.revoiceChords(upSrc, "octave_up");
        assertEquals(0.0, upOut.get(0).getStartBeat());
        assertEquals(90, upOut.get(0).getPitch());
        assertEquals(90 % 12, upOut.get(0).getPitch() % 12);
        assertEquals(1.0, upOut.get(1).getStartBeat());
        assertEquals(72, upOut.get(1).getPitch());

        List<MidiNote> downSrc = List.of(
                new MidiNote(72, 1.0, 1.0, 80, 1.0),
                new MidiNote(40, 0.0, 1.0, 80, 1.0)
        );
        List<MidiNote> downOut = MidiHumanizer.revoiceChords(downSrc, "octave_down");
        assertEquals(0.0, downOut.get(0).getStartBeat());
        assertEquals(40, downOut.get(0).getPitch());
        assertEquals(40 % 12, downOut.get(0).getPitch() % 12);
        assertEquals(1.0, downOut.get(1).getStartBeat());
        assertEquals(60, downOut.get(1).getPitch());
    }

    @Test
    void humanizeGuardsEmptyAndNaNInputs() {
        assertTrue(MidiHumanizer.humanize(null, 35.0, 0.01, 6, 42L).isEmpty());
        assertTrue(MidiHumanizer.humanize(List.of(), 35.0, 0.01, 6, 42L).isEmpty());

        MidiNote nanNote = new MidiNote(60, Double.NaN, Double.NaN, 80, Double.NaN);
        MidiNote tinyDurNote = new MidiNote(64, 1.0, 0.01, 80, 0.5);
        List<MidiNote> out = MidiHumanizer.humanize(Arrays.asList(nanNote, null, tinyDurNote), Double.NaN, Double.NaN, 0, 7L);
        assertEquals(2, out.size());
        MidiNote sanitized = out.get(0);
        assertEquals(0.0, sanitized.getStartBeat());
        assertEquals(1.0, sanitized.getDuration());
        assertEquals(1.0, sanitized.getConfidence());
        assertEquals(0.05, out.get(1).getDuration());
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
