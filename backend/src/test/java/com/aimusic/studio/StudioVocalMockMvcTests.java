package com.aimusic.studio;

import com.aimusic.studio.audio.JavaAudioFallbackService;
import com.aimusic.studio.model.ProjectState;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest
@AutoConfigureMockMvc
class StudioVocalMockMvcTests {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private JavaAudioFallbackService audioService;

    private byte[] makeTestWav(double durationSec, int sr) {
        int total = (int) (durationSec * sr);
        float[] samples = new float[total];
        for (int i = 0; i < total; i++) {
            samples[i] = 0.25f * (float) Math.sin(2.0 * Math.PI * 330.0 * i / sr);
        }
        return audioService.encodeWavMono(samples, sr);
    }

    @Test
    void vocalClipUploadPersistsStartBarAndClampedOffsetMs() throws Exception {
        String pid = "vocal_sync_test_" + System.currentTimeMillis();
        ProjectState state = ProjectState.createDefault(pid, "Vocal Sync Test");
        state.getAnalysis().setBpm(92.0);
        state.getSongStructure().setTotalBars(16);

        mockMvc.perform(put("/api/projects/" + pid + "/sync")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(state)))
                .andExpect(status().isOk());

        MockMultipartFile vocalWav = new MockMultipartFile("file", "chorus_take.wav", "audio/wav", makeTestWav(1.5, 44100));
        MvcResult upload1 = mockMvc.perform(multipart("/api/audio/clip-upload")
                        .file(vocalWav)
                        .param("project_id", pid)
                        .param("track_id", "vocal")
                        .param("start_bar", "9")
                        .param("offset_ms", "-45.5"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.track_id").value("vocal"))
                .andExpect(jsonPath("$.clip.start_bar").value(9.0))
                .andExpect(jsonPath("$.clip.offset_ms").value(-45.5))
                .andReturn();

        JsonNode body1 = objectMapper.readTree(upload1.getResponse().getContentAsString());
        String audioRef = body1.path("audio_ref").asText();
        assertTrue(audioRef.startsWith("mem://clips/"));

        // Confirm audio clip is servable via /api/audio/asset
        mockMvc.perform(get("/api/audio/asset").param("ref", audioRef))
                .andExpect(status().isOk());

        // Confirm extreme offset_ms clamps to +-2000 ms
        MockMultipartFile secondWav = new MockMultipartFile("file", "take2.wav", "audio/wav", makeTestWav(0.8, 44100));
        mockMvc.perform(multipart("/api/audio/clip-upload")
                        .file(secondWav)
                        .param("project_id", pid)
                        .param("track_id", "vocal")
                        .param("start_bar", "13")
                        .param("offset_ms", "9999"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.clip.offset_ms").value(2000.0));

        mockMvc.perform(delete("/api/projects/" + pid)).andExpect(status().isOk());
    }

    @Test
    void synthesizeStudioVocalValidatesRequiredFieldsAndMissingKey() throws Exception {
        mockMvc.perform(post("/api/studio/synthesize-vocal")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"project_id\":\"\",\"text\":\"Hello\"}"))
                .andExpect(status().isBadRequest());

        mockMvc.perform(post("/api/studio/synthesize-vocal")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"project_id\":\"test_pid\",\"text\":\"   \"}"))
                .andExpect(status().isBadRequest());

        // Without valid GEMINI_API_KEY in test env, returns clear 400 Bad Request
        mockMvc.perform(post("/api/studio/synthesize-vocal")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"project_id\":\"test_pid\",\"text\":\"Hát thử một câu\",\"start_bar\":5}"))
                .andExpect(status().isBadRequest());
    }
}
