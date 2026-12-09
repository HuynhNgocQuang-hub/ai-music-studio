package com.aimusic.studio.agents;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

public final class LlmContextHolder {

    private static final Logger log = LoggerFactory.getLogger(LlmContextHolder.class);
    private static final ObjectMapper MAPPER = new ObjectMapper();

    public record LlmOverrides(
            String geminiApiKey,
            String openaiApiKey,
            String defaultProvider,
            Map<String, String> agentProviders
    ) {
        public LlmOverrides(String geminiApiKey, String openaiApiKey, String defaultProvider) {
            this(geminiApiKey, openaiApiKey, defaultProvider, null);
        }
    }

    private static final class JobBudget {
        final long deadlineNanos;
        final Set<String> failedProviders = ConcurrentHashMap.newKeySet();
        volatile boolean allExternalFailed = false;

        JobBudget(long deadlineNanos) {
            this.deadlineNanos = deadlineNanos;
        }
    }

    private static final ThreadLocal<LlmOverrides> CONTEXT = new ThreadLocal<>();
    private static final ThreadLocal<JobBudget> JOB_BUDGET = new ThreadLocal<>();

    private LlmContextHolder() {}

    public static void set(LlmOverrides overrides) {
        if (overrides == null) {
            CONTEXT.remove();
        } else {
            CONTEXT.set(overrides);
        }
    }

    public static LlmOverrides get() {
        return CONTEXT.get();
    }

    public static void clear() {
        CONTEXT.remove();
    }

    public static void startJobBudget(double timeoutSeconds) {
        long ms = Math.max(1000L, (long) (timeoutSeconds * 1000.0));
        JOB_BUDGET.set(new JobBudget(System.nanoTime() + ms * 1_000_000L));
    }

    public static void clearJobBudget() {
        JOB_BUDGET.remove();
    }

    public static void markExternalLlmFailure() {
        markExternalLlmFailure(null);
    }

    public static void markExternalLlmFailure(String provider) {
        JobBudget budget = JOB_BUDGET.get();
        if (budget == null) return;
        if (provider == null || provider.isBlank()) {
            budget.allExternalFailed = true;
        } else {
            budget.failedProviders.add(provider.trim().toLowerCase(Locale.ROOT));
        }
    }

    public static boolean shouldSkipExternalLlm() {
        return shouldSkipExternalLlm(null);
    }

    public static boolean shouldSkipExternalLlm(String provider) {
        JobBudget budget = JOB_BUDGET.get();
        if (budget == null) return false;
        if (budget.allExternalFailed) return true;
        if (provider != null && !provider.isBlank()
                && budget.failedProviders.contains(provider.trim().toLowerCase(Locale.ROOT))) {
            return true;
        }
        return System.nanoTime() >= (budget.deadlineNanos - 4_000_000_000L);
    }

    public static boolean hasRemainingBudget() {
        JobBudget budget = JOB_BUDGET.get();
        if (budget == null) return true;
        return System.nanoTime() < (budget.deadlineNanos - 4_000_000_000L);
    }

    public static boolean hasActiveBudget() {
        return JOB_BUDGET.get() != null;
    }

    public static int getEffectiveTimeoutSeconds(int defaultSeconds) {
        JobBudget budget = JOB_BUDGET.get();
        if (budget == null) {
            return defaultSeconds;
        }
        long remainingSec = Math.max(2L, (budget.deadlineNanos - System.nanoTime()) / 1_000_000_000L);
        return (int) Math.max(3L, Math.min(Math.max(5, defaultSeconds), Math.max(3L, remainingSec - 2L)));
    }

    public static LlmOverrides extractFromRequest(HttpServletRequest request) {
        if (request == null) return null;
        String g = sanitizeApiKey(request.getHeader("X-Gemini-Api-Key"));
        String o = sanitizeApiKey(request.getHeader("X-OpenAI-Api-Key"));
        String p = trimToNull(request.getHeader("X-LLM-Provider"));
        Map<String, String> agentMap = parseAgentProviders(trimToNull(request.getHeader("X-Agent-Providers")));
        if (g == null && o == null && p == null && agentMap == null) {
            return null;
        }
        return new LlmOverrides(g, o, p != null ? p.toLowerCase(Locale.ROOT) : null, agentMap);
    }

    private static String sanitizeApiKey(String val) {
        String trimmed = trimToNull(val);
        if (trimmed == null) return null;
        if (trimmed.indexOf('\r') >= 0 || trimmed.indexOf('\n') >= 0) {
            log.warn("Ignoring API key header containing CR/LF control characters.");
            return null;
        }
        return trimmed;
    }

    private static Map<String, String> parseAgentProviders(String rawJson) {
        if (rawJson == null) return null;
        try {
            Map<String, Object> parsed = MAPPER.readValue(rawJson, new TypeReference<>() {});
            if (parsed == null || parsed.isEmpty()) return null;
            Map<String, String> normalized = new LinkedHashMap<>();
            for (Map.Entry<String, Object> e : parsed.entrySet()) {
                if (e.getKey() == null || e.getValue() == null) continue;
                String role = e.getKey().trim().toLowerCase(Locale.ROOT);
                String provider = e.getValue().toString().trim().toLowerCase(Locale.ROOT);
                if (!role.isEmpty() && !provider.isEmpty()) {
                    normalized.put(role, provider);
                }
            }
            return normalized.isEmpty() ? null : Collections.unmodifiableMap(normalized);
        } catch (Exception ex) {
            log.warn("Ignoring invalid X-Agent-Providers header: {}", ex.getMessage());
            return null;
        }
    }

    private static String trimToNull(String val) {
        if (val == null) return null;
        String trimmed = val.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }
}
