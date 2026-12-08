package com.aimusic.studio.agents;

import com.aimusic.studio.model.ChordEvent;
import com.aimusic.studio.model.MidiNote;
import com.aimusic.studio.model.SongSection;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Random;

/**
 * Phase 11A MIDI expressive engine: Swing/Humanize, Drop-2/Open Chord Revoicing,
 * Chord Arpeggiator, and Section Turnaround Drum Fills.
 */
public final class MidiHumanizer {

    private MidiHumanizer() {}

    public static List<MidiNote> humanize(
            List<MidiNote> source,
            double swingPct,
            double timingJitterBeats,
            int velocityJitter,
            long seed
    ) {
        return humanize(source, swingPct, timingJitterBeats, velocityJitter, seed, 4);
    }

    /**
     * Applies deterministic swing, micro-timing jitter, and velocity humanization to MIDI notes.
     */
    public static List<MidiNote> humanize(
            List<MidiNote> source,
            double swingPct,
            double timingJitterBeats,
            int velocityJitter,
            long seed,
            int beatsPerBar
    ) {
        if (source == null || source.isEmpty()) {
            return List.of();
        }
        double safeSwing = Double.isFinite(swingPct) ? swingPct : 0.0;
        double safeJitter = Double.isFinite(timingJitterBeats) ? timingJitterBeats : 0.0;
        double clampedSwing = Math.max(0.0, Math.min(75.0, safeSwing));
        double clampedJitter = Math.max(0.0, Math.min(0.08, safeJitter));
        int clampedVel = Math.max(0, Math.min(28, velocityJitter));
        boolean compoundSixEight = beatsPerBar == 6;

        Random rng = new Random(seed);
        List<MidiNote> out = new ArrayList<>(source.size());
        for (MidiNote n : source) {
            if (n == null) continue;
            double beat = Double.isFinite(n.getStartBeat()) ? Math.max(0.0, n.getStartBeat()) : 0.0;
            double dur = Double.isFinite(n.getDuration()) ? Math.max(0.05, n.getDuration()) : 0.25;
            double conf = Double.isFinite(n.getConfidence()) ? Math.max(0.0, Math.min(1.0, n.getConfidence())) : 1.0;

            double frac = beat - Math.floor(beat);
            double swingOffset = 0.0;
            if (clampedSwing > 0.0) {
                if (compoundSixEight) {
                    // In 6/8 (beatsPerBar == 6), integer beats are eighth notes grouped in 3s (0,1,2 | 3,4,5).
                    if (Math.abs(frac - 0.5) < 0.14) {
                        swingOffset = (clampedSwing / 100.0) * 0.12;
                    } else if (frac < 0.14 || frac > 0.86) {
                        int posInGroup = (int) Math.floorMod(Math.round(beat), 3L);
                        if (posInGroup == 1) {
                            swingOffset = (clampedSwing / 100.0) * 0.14;
                        } else if (posInGroup == 2) {
                            swingOffset = (clampedSwing / 100.0) * 0.08;
                        }
                    }
                } else if (Math.abs(frac - 0.5) < 0.14) {
                    swingOffset = (clampedSwing / 100.0) * 0.16;
                } else if (Math.abs(frac - 0.25) < 0.07 || Math.abs(frac - 0.75) < 0.07) {
                    swingOffset = (clampedSwing / 100.0) * 0.08;
                }
            }
            double micro = clampedJitter > 0.0 ? (rng.nextDouble() * 2.0 - 1.0) * clampedJitter : 0.0;
            double rawStart = beat + swingOffset + micro;
            double nextStart = Double.isFinite(rawStart) ? Math.max(0.0, Math.round(Math.max(0.0, rawStart) * 1000.0) / 1000.0) : 0.0;

            int velDelta = clampedVel > 0 ? rng.nextInt(clampedVel * 2 + 1) - clampedVel : 0;
            int nextVel = Math.max(12, Math.min(127, n.getVelocity() + velDelta));

            out.add(new MidiNote(n.getPitch(), nextStart, dur, nextVel, conf));
        }
        out.sort(Comparator.comparingDouble(MidiNote::getStartBeat).thenComparingInt(MidiNote::getPitch));
        return out;
    }

    public static List<MidiNote> revoiceChords(List<MidiNote> source, String voicingStyle) {
        if (source == null || source.isEmpty()) {
            return List.of();
        }
        String style = voicingStyle != null ? voicingStyle.trim().toLowerCase(Locale.ROOT) : "drop2";
        if ("octave_up".equals(style)) {
            return shiftOctave(source, 12);
        }
        if ("octave_down".equals(style)) {
            return shiftOctave(source, -12);
        }

        // Group simultaneous chord notes (within 0.06 beats)
        List<MidiNote> sorted = new ArrayList<>(source.size());
        for (MidiNote n : source) {
            if (n != null) sorted.add(n.copy());
        }
        sorted.sort(Comparator.comparingDouble(MidiNote::getStartBeat).thenComparingInt(MidiNote::getPitch));

        List<List<MidiNote>> clusters = new ArrayList<>();
        for (MidiNote n : sorted) {
            if (clusters.isEmpty()) {
                List<MidiNote> c = new ArrayList<>();
                c.add(n);
                clusters.add(c);
            } else {
                List<MidiNote> last = clusters.get(clusters.size() - 1);
                if (Math.abs(n.getStartBeat() - last.get(0).getStartBeat()) <= 0.06) {
                    last.add(n);
                } else {
                    List<MidiNote> c = new ArrayList<>();
                    c.add(n);
                    clusters.add(c);
                }
            }
        }

        List<MidiNote> result = new ArrayList<>(sorted.size());
        for (List<MidiNote> cluster : clusters) {
            cluster.sort(Comparator.comparingInt(MidiNote::getPitch));
            if (cluster.size() >= 3) {
                if ("open".equals(style)) {
                    // Spread middle voice(s) up an octave for open lush voicing
                    MidiNote middle = cluster.get(1);
                    int p = middle.getPitch() + 12;
                    while (p > 96) p -= 12;
                    middle.setPitch(p);
                } else {
                    // Drop-2: drop second-highest voice down an octave
                    int dropIdx = cluster.size() - 2;
                    MidiNote target = cluster.get(dropIdx);
                    int p = target.getPitch() - 12;
                    while (p < 36) p += 12;
                    target.setPitch(p);
                }
            }
            result.addAll(cluster);
        }
        result.sort(Comparator.comparingDouble(MidiNote::getStartBeat).thenComparingInt(MidiNote::getPitch));
        return result;
    }

    private static List<MidiNote> shiftOctave(List<MidiNote> source, int semitones) {
        List<MidiNote> out = new ArrayList<>(source.size());
        for (MidiNote n : source) {
            if (n == null) continue;
            int p = n.getPitch() + semitones;
            while (p > 96) p -= 12;
            while (p < 36) p += 12;
            double start = Double.isFinite(n.getStartBeat()) ? Math.max(0.0, n.getStartBeat()) : 0.0;
            double dur = Double.isFinite(n.getDuration()) ? Math.max(0.05, n.getDuration()) : 0.25;
            double conf = Double.isFinite(n.getConfidence()) ? Math.max(0.0, Math.min(1.0, n.getConfidence())) : 1.0;
            out.add(new MidiNote(p, start, dur, n.getVelocity(), conf));
        }
        out.sort(Comparator.comparingDouble(MidiNote::getStartBeat).thenComparingInt(MidiNote::getPitch));
        return out;
    }

    public static List<MidiNote> arpeggiateChords(
            List<ChordEvent> chords,
            int totalBars,
            int beatsPerBar,
            String pattern,
            double stepBeats
    ) {
        int bars = Math.max(1, totalBars);
        int bpb = Math.max(2, beatsPerBar);
        double safeStep = Double.isFinite(stepBeats) ? stepBeats : 0.5;
        double step = Math.max(0.25, Math.min(1.0, safeStep));
        String mode = pattern != null ? pattern.trim().toLowerCase(Locale.ROOT) : "up_down";

        Map<Integer, String> chordByBar = new LinkedHashMap<>();
        if (chords != null) {
            for (ChordEvent c : chords) {
                if (c != null && c.getSymbol() != null && !c.getSymbol().isBlank()) {
                    chordByBar.put(c.getBar(), c.getSymbol());
                }
            }
        }

        List<MidiNote> out = new ArrayList<>();
        String lastSymbol = "C";
        for (int bar = 1; bar <= bars; bar++) {
            String sym = chordByBar.getOrDefault(bar, lastSymbol);
            lastSymbol = sym;
            List<Integer> pcs = MusicTheory.parseChordSymbol(sym).pitchClasses();
            if (pcs.isEmpty()) pcs = List.of(0, 4, 7);

            List<Integer> pitches = new ArrayList<>(pcs.size() + 1);
            int base = 60;
            for (int i = 0; i < pcs.size(); i++) {
                int p = base + pcs.get(i);
                if (i > 0 && p <= pitches.get(i - 1)) p += 12;
                pitches.add(p);
            }
            int topOct = pitches.get(0) + 12;
            while (topOct > 84) topOct -= 12;
            pitches.add(topOct);

            List<Integer> seq = buildArpSequence(pitches, mode);
            int stepsInBar = Math.max(1, (int) Math.round(bpb / step));
            double barStart = (bar - 1) * (double) bpb;
            for (int s = 0; s < stepsInBar; s++) {
                int pitch = seq.get(s % seq.size());
                int vel = (s % 2 == 0) ? 78 : 64;
                if ("broken_chill".equals(mode) && s == stepsInBar - 1) {
                    vel = 56;
                }
                double nextStart = Math.max(0.0, Math.round((barStart + s * step) * 1000.0) / 1000.0);
                out.add(new MidiNote(
                        pitch,
                        nextStart,
                        Math.max(0.2, step * 0.9),
                        vel,
                        1.0
                ));
            }
        }
        return out;
    }

    private static List<Integer> buildArpSequence(List<Integer> pitches, String mode) {
        if ("down".equals(mode)) {
            List<Integer> rev = new ArrayList<>(pitches.size());
            for (int i = pitches.size() - 1; i >= 0; i--) rev.add(pitches.get(i));
            return rev;
        }
        if ("broken_chill".equals(mode) && pitches.size() >= 4) {
            return List.of(pitches.get(0), pitches.get(2), pitches.get(1), pitches.get(3));
        }
        if ("up_down".equals(mode) && pitches.size() >= 3) {
            List<Integer> seq = new ArrayList<>(pitches);
            for (int i = pitches.size() - 2; i >= 1; i--) seq.add(pitches.get(i));
            return seq;
        }
        return pitches;
    }

    public static List<MidiNote> addSectionTurnaroundFills(
            List<MidiNote> drumNotes,
            List<SongSection> sections,
            int beatsPerBar,
            String genre
    ) {
        List<MidiNote> out = new ArrayList<>();
        if (drumNotes != null) {
            for (MidiNote n : drumNotes) {
                if (n != null) out.add(n);
            }
        }
        if (sections == null || sections.size() < 2 || beatsPerBar < 3) {
            out.sort(Comparator.comparingDouble(MidiNote::getStartBeat).thenComparingInt(MidiNote::getPitch));
            return out;
        }
        String lowered = genre != null ? genre.toLowerCase(Locale.ROOT) : "";
        boolean soft = lowered.contains("chill") || lowered.contains("ballad") || lowered.contains("lofi") || lowered.contains("lo-fi");

        for (int i = 0; i < sections.size() - 1; i++) {
            SongSection curr = sections.get(i);
            SongSection next = sections.get(i + 1);
            if (curr == null || next == null) continue;
            String currName = curr.getName() != null ? curr.getName().toLowerCase(Locale.ROOT) : "";
            String nextName = next.getName() != null ? next.getName().toLowerCase(Locale.ROOT) : "";
            if (currName.contains("count-in") || nextName.contains("tail") || curr.getBars() < 2) continue;
            if (soft && (currName.contains("intro") || currName.contains("outro"))) continue;

            int endBar = curr.getStartBar() + curr.getBars() - 1;
            double barStart = (endBar - 1) * (double) beatsPerBar;
            double fillBeat = beatsPerBar == 6 ? 4.5 : (beatsPerBar - 1.0);
            double fillStart = barStart + fillBeat;
            double barEnd = barStart + beatsPerBar;

            if (hasExistingTurnaroundFill(out, fillStart, barEnd)) {
                continue;
            }

            int v1 = soft ? 44 : 88;
            int v2 = soft ? 52 : 98;
            int v3 = soft ? 58 : 108;
            // Snare (38) + Tom (45 / 47) turnaround
            out.add(new MidiNote(47, fillStart, 0.25, v1, 1.0));
            out.add(new MidiNote(45, fillStart + 0.5, 0.25, v2, 1.0));
            if (beatsPerBar >= 3) {
                out.add(new MidiNote(38, fillStart + 0.75, 0.2, v3, 1.0));
            }
        }
        out.sort(Comparator.comparingDouble(MidiNote::getStartBeat).thenComparingInt(MidiNote::getPitch));
        return out;
    }

    private static boolean hasExistingTurnaroundFill(List<MidiNote> notes, double fillStart, double barEnd) {
        int snareHits = 0;
        for (MidiNote n : notes) {
            double sb = n.getStartBeat();
            if (sb >= fillStart - 0.15 && sb < barEnd) {
                int pitch = n.getPitch();
                if (pitch == 45 || pitch == 47) {
                    return true;
                }
                if (pitch == 38 && ++snareHits >= 2) {
                    return true;
                }
            }
        }
        return false;
    }
}
