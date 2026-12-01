package com.aimusic.studio.agents;

import com.aimusic.studio.audio.JavaAudioFallbackService;
import com.aimusic.studio.config.AppProperties;
import com.aimusic.studio.model.AudioClip;
import com.aimusic.studio.model.LyricLine;
import com.aimusic.studio.model.ProjectState;
import com.aimusic.studio.model.SongSection;
import com.aimusic.studio.store.ProjectStateStore;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpHeaders;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicInteger;
import javax.net.ssl.SSLSession;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.*;

class GeminiInteractionsAndVocalTests {

    private final ObjectMapper objectMapper = new ObjectMapper();
    private final JavaAudioFallbackService audioFallback = new JavaAudioFallbackService(objectMapper);

    private static HttpResponse<String> stubResponse(int statusCode, String body) {
        return new HttpResponse<>() {
            @Override
            public int statusCode() {
                return statusCode;
            }

            @Override
            public HttpRequest request() {
                return HttpRequest.newBuilder(URI.create("https://generativelanguage.googleapis.com/v1beta/interactions")).build();
            }

            @Override
            public Optional<HttpResponse<String>> previousResponse() {
                return Optional.empty();
            }

            @Override
            public HttpHeaders headers() {
                return HttpHeaders.of(Map.of(), (a, b) -> true);
            }

            @Override
            public String body() {
                return body;
            }

            @Override
            public Optional<SSLSession> sslSession() {
                return Optional.empty();
            }

            @Override
            public URI uri() {
                return URI.create("https://generativelanguage.googleapis.com/v1beta/interactions");
            }

            @Override
            public HttpClient.Version version() {
                return HttpClient.Version.HTTP_1_1;
            }
        };
    }

    @Test
    void interactionsApiParsesStepsAndFallsBackOn503And404() throws Exception {
        List<String> requestedModels = new ArrayList<>();
        AtomicInteger callIndex = new AtomicInteger(0);

        GeminiProviderClient client = new GeminiProviderClient(objectMapper) {
            @Override
            HttpResponse<String> sendInteractionRequest(String apiKey, String jsonBody, int timeoutSec) throws Exception {
                JsonNode req = objectMapper.readTree(jsonBody);
                requestedModels.add(req.path("model").asText());
                int idx = callIndex.getAndIncrement();
                if (idx == 0) {
                    return stubResponse(503, "{\"error\":{\"message\":\"High demand\"}}");
                }
                return stubResponse(200, """
                        {
                          "status": "completed",
                          "steps": [
                            {"type": "model_output", "content": [{"type": "text", "text": "Here is my advice"}]},
                            {"type": "function_call", "name": "set_track_mix", "arguments": {"track": "vocal", "volume": 0.92}}
                          ]
                        }
                        """);
            }
        };

        AppProperties props = new AppProperties();
        props.setGeminiModel("gemini-3.8-flash");
        props.setJobTimeoutSeconds(120.0);

        LlmAdapter.ToolLlmResponse res = client.generateConversationWithTools(
                List.of(new LlmAdapter.ChatTurn("user", "Help mix")),
                "Boost vocal slightly",
                "You are a producer",
                new byte[]{1, 2, 3, 4},
                "audio/wav",
                List.of(Map.of("name", "set_track_mix", "description", "Set track mix",
                        "parameters", Map.of("type", "OBJECT", "properties", Map.of()))),
                "test-valid-gemini-key-999",
                props
        );

        assertEquals(List.of("gemini-3.8-flash", "gemini-3.5-flash-lite"), requestedModels);
        assertEquals("Here is my advice", res.text());
        assertEquals(1, res.toolCalls().size());
        assertEquals("set_track_mix", res.toolCalls().get(0).name());
        assertEquals(0.92, ((Number) res.toolCalls().get(0).arguments().get("volume")).doubleValue(), 0.001);
        assertEquals("gemini-3.5-flash-lite", res.model());
    }

    @Test
    void ttsVocalSynthesisResamples24kTo44kAndAlignsToSongSections() throws Exception {
        // Generate 1.0s mono 24 kHz sine WAV (mimicking gemini-3.8-flash-tts output)
        int sr24k = 24000;
        float[] samples24k = new float[sr24k];
        for (int i = 0; i < sr24k; i++) {
            samples24k[i] = 0.25f * (float) Math.sin(2.0 * Math.PI * 220.0 * i / sr24k);
        }
        byte[] ttsWav24k = audioFallback.encodeWavMono(samples24k, sr24k);
        String b64Audio = Base64.getEncoder().encodeToString(ttsWav24k);

        GeminiProviderClient mockTtsClient = new GeminiProviderClient(objectMapper) {
            @Override
            HttpResponse<String> sendInteractionRequest(String apiKey, String jsonBody, int timeoutSec) throws Exception {
                JsonNode req = objectMapper.readTree(jsonBody);
                String model = req.path("model").asText();
                if ("lyria-3.5".equals(model)) {
                    return stubResponse(429, "{\"error\":{\"message\":\"limit: 0 on free tier\"}}");
                }
                assertEquals("gemini-3.8-flash-tts", model);
                String body = "{\"status\":\"completed\",\"steps\":[{\"type\":\"model_output\",\"content\":[{\"type\":\"audio\",\"data\":\""
                        + b64Audio + "\",\"mime_type\":\"audio/wav\"}]}]}";
                return stubResponse(200, body);
            }
        };

        LlmAdapter adapter = new LlmAdapter("test-valid-gemini-key-999", "", "gemini", objectMapper);
        ProjectStateStore store = new ProjectStateStore(objectMapper, 3600, 3600, true);
        VocalSynthesisService vocalService = new VocalSynthesisService(mockTtsClient, adapter, audioFallback, store);

        ProjectState state = ProjectState.createDefault("tts_proj_1", "Chill Vocal Test");
        state.getAnalysis().setBpm(100.0);
        state.getConfig().setGenre("Ballad");
        state.getConfig().setMood("Warm");
        state.getConfig().setVocalVoice("Aoede");
        state.getConfig().setGeminiMode("tts");
        state.getSongStructure().setTotalBars(16);
        state.getSongStructure().setSections(List.of(
                new SongSection("Verse 1", 5, 4, 0.55, false),
                new SongSection("Chorus", 9, 4, 0.85, true)
        ));
        state.getLyrics().setLines(List.of(
                new LyricLine("Verse 1", 5, "Đêm nay mưa rơi nhẹ bên hiên"),
                new LyricLine("Chorus", 9, "Còn lại giai điệu vang trong tim")
        ));

        VocalSynthesisService.SynthesisOutcome outcome = vocalService.populateFullSongVocals(state);
        assertTrue(outcome.usedGeminiAudio());
        assertEquals("gemini-3.8-flash-tts", outcome.method());
        assertEquals(2, outcome.clipsAdded());

        List<AudioClip> vocalClips = state.getTracks().get("vocal").getClips();
        assertEquals(2, vocalClips.size());
        assertEquals(5.0, vocalClips.get(0).getStartBar(), 0.001);
        assertEquals(9.0, vocalClips.get(1).getStartBar(), 0.001);

        byte[] storedBytes = store.getAudioBytes(vocalClips.get(0).getSource()).orElseThrow();
        JavaAudioFallbackService.DecodedWav decoded = audioFallback.decodeWavBytes(storedBytes);
        assertEquals(44100, decoded.sampleRate());

        // Single-section studio synthesis also adds an aligned 44.1 kHz clip at bar 13
        AudioClip bridgeClip = vocalService.synthesizeSingleSectionClip(state, "Khúc chuyển nhẹ nhàng", 13.0, "Kore", null);
        assertEquals(13.0, bridgeClip.getStartBar(), 0.001);
        assertTrue(store.getAudioBytes(bridgeClip.getSource()).isPresent());
    }
}
