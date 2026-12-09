package com.aimusic.studio.agents;

import com.aimusic.studio.config.AppProperties;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Google Gemini REST strategy implementation of {@link LlmProviderClient} using the
 * Gemini Interactions API ({@code /v1beta/interactions}, {@code Api-Revision: 2026-05-20})
 * with automatic multi-model fallback, TTS vocal synthesis, and Paid-tier Lyria support.
 */
@Component
public class GeminiProviderClient implements LlmProviderClient {

    private static final Logger log = LoggerFactory.getLogger(GeminiProviderClient.class);
    private static final String INTERACTIONS_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
    private static final String API_REVISION = "2026-05-20";
    private static final String DEFAULT_MODEL = "gemini-3.8-flash";
    private static final String RELIABLE_FALLBACK_MODEL = "gemini-3.5-flash-lite";
    private static final String TTS_MODEL = "gemini-3.8-flash-tts";
    private static final String TTS_FALLBACK_MODEL = "gemini-3.8-flash-lite-tts";
    private static final String LYRIA_MODEL = "lyria-3.5";
    private static final int MAX_INLINE_AUDIO_BYTES = 20_000_000;
    private static final long LYRIA_COOLDOWN_MS = 10 * 60 * 1000L;
    private static final long MODEL_404_TTL_MS = 10 * 60 * 1000L;
    private static final long TRANSIENT_COOLDOWN_MS = 45_000L;

    private record RedirectEntry(String targetModel, long expiresAtMs) {}

    private static final ConcurrentHashMap<String, RedirectEntry> MODEL_404_REDIRECTS = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, Long> LYRIA_BLOCKED_UNTIL = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, Long> MODEL_COOLDOWN_UNTIL = new ConcurrentHashMap<>();

    public record AudioResult(byte[] audioBytes, String mimeType, String text, String model) {}

    private final ObjectMapper objectMapper;
    private final HttpClient httpClient;

    @Autowired
    public GeminiProviderClient(ObjectMapper objectMapper) {
        this(objectMapper, HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(8)).build());
    }

    GeminiProviderClient(ObjectMapper objectMapper, HttpClient httpClient) {
        this.objectMapper = objectMapper;
        this.httpClient = httpClient;
    }

    @Override
    public LlmAdapter.Provider provider() {
        return LlmAdapter.Provider.GEMINI;
    }

    @Override
    public LlmAdapter.LlmResponse generate(
            String prompt,
            String systemPrompt,
            boolean asJson,
            String apiKey,
            AppProperties properties
    ) throws Exception {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("store", false);
        body.put("input", prompt != null ? prompt : "");
        if (systemPrompt != null && !systemPrompt.isBlank()) {
            body.put("system_instruction", systemPrompt);
        }
        Map<String, Object> genConfig = new LinkedHashMap<>();
        genConfig.put("temperature", asJson ? 0.3 : 0.5);
        body.put("generation_config", genConfig);
        if (asJson) {
            body.put("response_format", Map.of(
                    "type", "text",
                    "mime_type", "application/json"
            ));
        }

        int timeoutSec = LlmContextHolder.getEffectiveTimeoutSeconds(45);
        ModelResponse mr = executeWithFallbackModels(candidateTextModels(properties), apiKey, body, timeoutSec);
        JsonNode root = objectMapper.readTree(mr.body());
        StringBuilder textOut = new StringBuilder();
        extractStepsOutput(root, textOut, new ArrayList<>());
        return new LlmAdapter.LlmResponse(LlmAdapter.Provider.GEMINI, mr.model(), textOut.toString().trim(), null, false);
    }

    @Override
    public LlmAdapter.ToolLlmResponse generateWithTools(
            String prompt,
            String systemPrompt,
            byte[] audioBytes,
            String audioMime,
            List<Map<String, Object>> toolDeclarations,
            String apiKey,
            AppProperties properties
    ) throws Exception {
        return generateConversationWithTools(
                List.of(), prompt, systemPrompt, audioBytes, audioMime, toolDeclarations, apiKey, properties);
    }

    @Override
    public LlmAdapter.ToolLlmResponse generateConversationWithTools(
            List<LlmAdapter.ChatTurn> history,
            String prompt,
            String systemPrompt,
            byte[] audioBytes,
            String audioMime,
            List<Map<String, Object>> toolDeclarations,
            String apiKey,
            AppProperties properties
    ) throws Exception {
        List<Map<String, Object>> stepsInput = buildInteractionTurns(history, prompt, audioBytes, audioMime);

        Map<String, Object> body = new LinkedHashMap<>();
        body.put("store", false);
        body.put("input", stepsInput);
        if (systemPrompt != null && !systemPrompt.isBlank()) {
            body.put("system_instruction", systemPrompt);
        }
        if (toolDeclarations != null && !toolDeclarations.isEmpty()) {
            body.put("tools", toInteractionTools(toolDeclarations));
        }
        body.put("generation_config", Map.of("temperature", 0.42));

        int timeoutSec = LlmContextHolder.getEffectiveTimeoutSeconds(50);
        ModelResponse mr = executeWithFallbackModels(candidateTextModels(properties), apiKey, body, timeoutSec);
        JsonNode root = objectMapper.readTree(mr.body());

        StringBuilder replyText = new StringBuilder();
        List<LlmAdapter.ToolCall> calls = new ArrayList<>();
        extractStepsOutput(root, replyText, calls);
        return new LlmAdapter.ToolLlmResponse(
                LlmAdapter.Provider.GEMINI, mr.model(), replyText.toString().trim(), calls, false);
    }

    public AudioResult synthesizeVocalTts(
            String verbatimText,
            String style,
            String voice,
            String apiKey,
            int timeoutSeconds
    ) throws Exception {
        String safeVoice = (voice != null && !voice.isBlank()) ? voice.trim() : "Kore";
        String safeStyle = (style != null && !style.isBlank())
                ? style.trim()
                : "warm expressive singing performance with clear phrasing";

        Map<String, Object> textItem = new LinkedHashMap<>();
        textItem.put("type", "text");
        textItem.put("text", verbatimText != null ? verbatimText : "");
        textItem.put("annotations", List.of(Map.of(
                "type", "speech_metadata",
                "style", safeStyle
        )));

        Map<String, Object> body = new LinkedHashMap<>();
        body.put("store", false);
        body.put("input", List.of(Map.of(
                "type", "user_input",
                "content", List.of(textItem)
        )));
        body.put("response_format", Map.of("type", "audio"));
        body.put("generation_config", Map.of(
                "speech_config", List.of(Map.of("voice", safeVoice))
        ));

        ModelResponse mr = executeWithFallbackModels(
                List.of(TTS_MODEL, TTS_FALLBACK_MODEL), apiKey, body, Math.max(15, timeoutSeconds));
        JsonNode root = objectMapper.readTree(mr.body());
        AudioResult audio = extractFirstAudioStep(root, mr.model());
        if (audio == null || audio.audioBytes() == null || audio.audioBytes().length == 0) {
            throw new IllegalStateException("Gemini TTS returned empty audio payload.");
        }
        return audio;
    }

    public AudioResult generateMusicWithLyria(
            String prompt,
            String apiKey,
            int timeoutSeconds
    ) throws Exception {
        String keyHash = LlmHttpUtils.sha256Hex(apiKey != null ? apiKey : "");
        Long blockedUntil = LYRIA_BLOCKED_UNTIL.get(keyHash);
        if (blockedUntil != null && blockedUntil > System.currentTimeMillis()) {
            throw new IllegalStateException("Lyria 3.5 temporarily skipped (Free-tier / quota cooldown).");
        }

        Map<String, Object> body = new LinkedHashMap<>();
        body.put("model", LYRIA_MODEL);
        body.put("store", false);
        body.put("input", prompt != null ? prompt : "");

        String jsonBody = objectMapper.writeValueAsString(body);
        HttpResponse<String> resp = sendInteractionRequest(apiKey, jsonBody, Math.max(30, timeoutSeconds));
        if (resp.statusCode() == 429 || resp.statusCode() == 403) {
            if (LYRIA_BLOCKED_UNTIL.size() >= 64) {
                long now = System.currentTimeMillis();
                LYRIA_BLOCKED_UNTIL.entrySet().removeIf(e -> e.getValue() <= now);
                if (LYRIA_BLOCKED_UNTIL.size() >= 64) LYRIA_BLOCKED_UNTIL.clear();
            }
            LYRIA_BLOCKED_UNTIL.put(keyHash, System.currentTimeMillis() + LYRIA_COOLDOWN_MS);
        }
        if (resp.statusCode() < 200 || resp.statusCode() >= 300) {
            throw new IllegalStateException("Lyria 3.5 HTTP " + resp.statusCode()
                    + LlmHttpUtils.extractHttpErrorDetail(objectMapper, resp.body()));
        }
        JsonNode root = objectMapper.readTree(resp.body());
        AudioResult audio = extractFirstAudioStep(root, LYRIA_MODEL);
        if (audio == null || audio.audioBytes() == null || audio.audioBytes().length == 0) {
            throw new IllegalStateException("Lyria 3.5 returned empty audio payload.");
        }
        return audio;
    }

    private List<Map<String, Object>> toInteractionTools(List<Map<String, Object>> rawTools) {
        List<Map<String, Object>> tools = new ArrayList<>();
        for (Map<String, Object> tool : rawTools) {
            if (tool == null) continue;
            Map<String, Object> t = new LinkedHashMap<>();
            t.put("type", "function");
            t.put("name", tool.get("name"));
            if (tool.get("description") != null) {
                t.put("description", tool.get("description"));
            }
            Object params = tool.get("parameters");
            if (params != null) {
                t.put("parameters", LlmHttpUtils.lowercaseSchemaTypes(params));
            }
            tools.add(t);
        }
        return tools;
    }

    private static List<Map<String, Object>> buildInteractionTurns(
            List<LlmAdapter.ChatTurn> history,
            String currentPrompt,
            byte[] audioBytes,
            String audioMime
    ) {
        List<Map<String, Object>> turns = new ArrayList<>();
        String lastType = null;
        if (history != null) {
            for (LlmAdapter.ChatTurn turn : history) {
                if (turn == null || turn.content() == null || turn.content().isBlank()) continue;
                String stepType = ("assistant".equalsIgnoreCase(turn.role()) || "model".equalsIgnoreCase(turn.role()))
                        ? "model_output" : "user_input";
                if (turns.isEmpty() && !"user_input".equals(stepType)) {
                    continue;
                }
                String text = turn.content().trim();
                if (stepType.equals(lastType) && !turns.isEmpty()) {
                    @SuppressWarnings("unchecked")
                    List<Map<String, Object>> prevContent = (List<Map<String, Object>>) turns.get(turns.size() - 1).get("content");
                    prevContent.add(Map.of("type", "text", "text", text));
                } else {
                    List<Map<String, Object>> turnContent = new ArrayList<>();
                    turnContent.add(Map.of("type", "text", "text", text));
                    turns.add(Map.of("type", stepType, "content", turnContent));
                    lastType = stepType;
                }
            }
        }

        List<Map<String, Object>> currentContent = new ArrayList<>();
        if (audioBytes != null && audioBytes.length > 0 && audioBytes.length <= MAX_INLINE_AUDIO_BYTES) {
            String safeMime = (audioMime != null && !audioMime.isBlank()) ? audioMime : "audio/wav";
            currentContent.add(Map.of(
                    "type", "audio",
                    "data", Base64.getEncoder().encodeToString(audioBytes),
                    "mime_type", safeMime
            ));
        }
        currentContent.add(Map.of("type", "text", "text", currentPrompt != null ? currentPrompt : ""));

        if ("user_input".equals(lastType) && !turns.isEmpty()) {
            @SuppressWarnings("unchecked")
            List<Map<String, Object>> prevContent = (List<Map<String, Object>>) turns.get(turns.size() - 1).get("content");
            prevContent.addAll(currentContent);
        } else {
            turns.add(Map.of("type", "user_input", "content", currentContent));
        }
        return turns;
    }

    private void extractStepsOutput(
            JsonNode root,
            StringBuilder textOut,
            List<LlmAdapter.ToolCall> callsOut
    ) {
        JsonNode steps = root.path("steps");
        if (steps.isArray() && !steps.isEmpty()) {
            for (JsonNode step : steps) {
                String stepType = step.path("type").asText("");
                if ("model_output".equals(stepType)) {
                    JsonNode content = step.path("content");
                    if (content.isArray()) {
                        for (JsonNode part : content) {
                            if ("text".equals(part.path("type").asText("")) && part.hasNonNull("text")) {
                                textOut.append(part.path("text").asText(""));
                            }
                        }
                    }
                } else if ("function_call".equals(stepType)) {
                    String fnName = step.path("name").asText("");
                    JsonNode argsNode = step.path("arguments");
                    Map<String, Object> args = argsNode.isObject()
                            ? objectMapper.convertValue(argsNode, new TypeReference<>() {})
                            : Map.of();
                    if (!fnName.isBlank()) {
                        callsOut.add(new LlmAdapter.ToolCall(fnName, args));
                    }
                }
            }
            return;
        }

        // Backwards-compatible fallback for mocked generateContent responses in isolated unit tests
        JsonNode respParts = root.path("candidates").path(0).path("content").path("parts");
        if (respParts.isArray()) {
            for (JsonNode p : respParts) {
                if (p.hasNonNull("text")) {
                    textOut.append(p.path("text").asText(""));
                }
                if (p.has("functionCall")) {
                    JsonNode fc = p.path("functionCall");
                    String fnName = fc.path("name").asText("");
                    Map<String, Object> args = fc.has("args") && fc.path("args").isObject()
                            ? objectMapper.convertValue(fc.path("args"), new TypeReference<>() {})
                            : Map.of();
                    if (!fnName.isBlank()) {
                        callsOut.add(new LlmAdapter.ToolCall(fnName, args));
                    }
                }
            }
        }
    }

    private AudioResult extractFirstAudioStep(JsonNode root, String modelUsed) {
        JsonNode steps = root.path("steps");
        byte[] lastAudio = null;
        String lastMime = "audio/wav";
        StringBuilder textOut = new StringBuilder();
        if (steps.isArray()) {
            for (JsonNode step : steps) {
                if (!"model_output".equals(step.path("type").asText(""))) continue;
                JsonNode content = step.path("content");
                if (!content.isArray()) continue;
                for (JsonNode part : content) {
                    String pType = part.path("type").asText("");
                    if ("audio".equals(pType) && part.hasNonNull("data")) {
                        String b64 = part.path("data").asText("");
                        if (!b64.isBlank()) {
                            lastAudio = Base64.getDecoder().decode(b64);
                            String m = part.path("mime_type").asText("audio/wav");
                            if (!m.isBlank()) lastMime = m;
                        }
                    } else if ("text".equals(pType) && part.hasNonNull("text")) {
                        if (textOut.length() > 0) textOut.append('\n');
                        textOut.append(part.path("text").asText(""));
                    }
                }
            }
        }
        return lastAudio != null ? new AudioResult(lastAudio, lastMime, textOut.toString().trim(), modelUsed) : null;
    }

    private record ModelResponse(String model, String body) {}

    private static List<String> candidateTextModels(AppProperties properties) {
        String configured = properties.getGeminiModel() != null && !properties.getGeminiModel().isBlank()
                ? properties.getGeminiModel().trim() : DEFAULT_MODEL;
        String redirected = resolveModelRedirect(configured);
        Set<String> ordered = new LinkedHashSet<>();
        if (!redirected.toLowerCase(Locale.ROOT).startsWith("gemini-2.")
                && !redirected.toLowerCase(Locale.ROOT).startsWith("gemini-1.")) {
            ordered.add(redirected);
        }
        ordered.add(DEFAULT_MODEL);
        ordered.add(RELIABLE_FALLBACK_MODEL);
        return new ArrayList<>(ordered);
    }

    private static String resolveModelRedirect(String model) {
        if (model == null) return DEFAULT_MODEL;
        String key = model.toLowerCase(Locale.ROOT);
        RedirectEntry entry = MODEL_404_REDIRECTS.get(key);
        if (entry == null) return model;
        if (entry.expiresAtMs() <= System.currentTimeMillis()) {
            MODEL_404_REDIRECTS.remove(key, entry);
            return model;
        }
        return entry.targetModel();
    }

    private static void recordModel404Redirect(String lowerModel, String targetModel) {
        long nowTs = System.currentTimeMillis();
        if (MODEL_404_REDIRECTS.size() >= 64) {
            MODEL_404_REDIRECTS.entrySet().removeIf(e -> e.getValue().expiresAtMs() <= nowTs);
            if (MODEL_404_REDIRECTS.size() >= 64) MODEL_404_REDIRECTS.clear();
        }
        MODEL_404_REDIRECTS.put(lowerModel, new RedirectEntry(targetModel, nowTs + MODEL_404_TTL_MS));
    }

    private ModelResponse executeWithFallbackModels(
            List<String> models,
            String apiKey,
            Map<String, Object> baseBody,
            int timeoutSec
    ) throws Exception {
        Exception lastErr = null;
        HttpResponse<String> lastResp = null;
        String keyHash = LlmHttpUtils.sha256Hex(apiKey != null ? apiKey : "");
        long now = System.currentTimeMillis();
        List<String> orderedModels = prioritizeHealthyModels(models, keyHash, now);
        String lastModel = orderedModels.isEmpty() ? DEFAULT_MODEL : orderedModels.get(0);

        for (int i = 0; i < orderedModels.size(); i++) {
            String candidate = orderedModels.get(i);
            if (i > 0 && LlmContextHolder.hasActiveBudget() && !LlmContextHolder.hasRemainingBudget()) {
                log.warn("Skipping fallback Gemini model '{}' because job budget is exhausted.", candidate);
                break;
            }
            int attemptTimeoutSec = LlmContextHolder.hasActiveBudget()
                    ? LlmContextHolder.getEffectiveTimeoutSeconds(timeoutSec)
                    : timeoutSec;
            lastModel = candidate;
            Map<String, Object> reqBody = new LinkedHashMap<>(baseBody);
            reqBody.put("model", candidate);
            String jsonBody = objectMapper.writeValueAsString(reqBody);
            try {
                HttpResponse<String> resp = sendInteractionRequest(apiKey, jsonBody, attemptTimeoutSec);
                lastResp = resp;
                int code = resp.statusCode();
                if (code >= 200 && code < 300) {
                    MODEL_COOLDOWN_UNTIL.remove(keyHash + ":" + candidate.toLowerCase(Locale.ROOT));
                    return new ModelResponse(candidate, resp.body());
                }
                boolean retryable = (code == 404 || code == 503 || code == 429 || code == 500 || code == 502);
                String lowerCand = candidate.toLowerCase(Locale.ROOT);
                if (code == 404 && !RELIABLE_FALLBACK_MODEL.equalsIgnoreCase(candidate) && !lowerCand.contains("tts")) {
                    recordModel404Redirect(lowerCand, RELIABLE_FALLBACK_MODEL);
                }
                if ((code == 503 || code == 429 || code == 500 || code == 502) && orderedModels.size() > 1) {
                    markModelCooldown(keyHash, lowerCand);
                }
                if (retryable && i < orderedModels.size() - 1) {
                    log.warn("Gemini model '{}' returned HTTP {}; trying fallback model '{}'.",
                            candidate, code, orderedModels.get(i + 1));
                    continue;
                }
                throw new IllegalStateException("Gemini HTTP " + code
                        + LlmHttpUtils.extractHttpErrorDetail(objectMapper, resp.body()));
            } catch (HttpTimeoutException ex) {
                lastErr = ex;
                if (orderedModels.size() > 1) {
                    markModelCooldown(keyHash, candidate.toLowerCase(Locale.ROOT));
                }
                if (i < orderedModels.size() - 1) {
                    log.warn("Gemini model '{}' timed out after {}s; trying fallback model '{}'.",
                            candidate, attemptTimeoutSec, orderedModels.get(i + 1));
                    continue;
                }
                throw ex;
            }
        }
        if (lastResp != null) {
            throw new IllegalStateException("Gemini HTTP " + lastResp.statusCode()
                    + LlmHttpUtils.extractHttpErrorDetail(objectMapper, lastResp.body()));
        }
        if (lastErr != null) throw lastErr;
        throw new IllegalStateException("Gemini request failed for model " + lastModel);
    }

    private static void markModelCooldown(String keyHash, String lowerModel) {
        if (MODEL_COOLDOWN_UNTIL.size() >= 64) {
            long nowTs = System.currentTimeMillis();
            MODEL_COOLDOWN_UNTIL.entrySet().removeIf(e -> e.getValue() <= nowTs);
            if (MODEL_COOLDOWN_UNTIL.size() >= 64) MODEL_COOLDOWN_UNTIL.clear();
        }
        MODEL_COOLDOWN_UNTIL.put(keyHash + ":" + lowerModel, System.currentTimeMillis() + TRANSIENT_COOLDOWN_MS);
    }

    private static List<String> prioritizeHealthyModels(List<String> models, String keyHash, long nowMs) {
        if (models == null || models.size() <= 1) {
            return models != null ? models : List.of();
        }
        List<String> healthy = new ArrayList<>();
        List<String> cooling = new ArrayList<>();
        for (String model : models) {
            Long until = MODEL_COOLDOWN_UNTIL.get(keyHash + ":" + model.toLowerCase(Locale.ROOT));
            if (until != null && until > nowMs) {
                cooling.add(model);
            } else {
                healthy.add(model);
            }
        }
        if (healthy.isEmpty()) {
            return models;
        }
        healthy.addAll(cooling);
        return healthy;
    }

    HttpResponse<String> sendInteractionRequest(String apiKey, String jsonBody, int timeoutSec) throws Exception {
        HttpRequest req = HttpRequest.newBuilder()
                .uri(URI.create(INTERACTIONS_URL))
                .timeout(Duration.ofSeconds(Math.max(5, timeoutSec)))
                .header("Content-Type", "application/json")
                .header("Api-Revision", API_REVISION)
                .header("x-goog-api-key", apiKey)
                .POST(HttpRequest.BodyPublishers.ofString(jsonBody))
                .build();
        return httpClient.send(req, HttpResponse.BodyHandlers.ofString());
    }
}
