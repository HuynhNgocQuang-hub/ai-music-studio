package com.aimusic.studio;

import com.aimusic.studio.cloud.CloudDatabaseService;
import com.aimusic.studio.cloud.JwtService;
import com.aimusic.studio.cloud.ObjectStorageService;
import com.aimusic.studio.cloud.QuotaRateLimitService;
import com.aimusic.studio.cloud.UserPrincipal;
import com.aimusic.studio.model.LyricLine;
import com.aimusic.studio.model.MidiNote;
import com.aimusic.studio.model.ProjectState;
import com.aimusic.studio.store.ProjectStateStore;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.hamcrest.Matchers.greaterThan;
import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest
@AutoConfigureMockMvc
class CloudPhase8Tests {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private JwtService jwtService;

    @Autowired
    private ProjectStateStore store;

    @Autowired
    private CloudDatabaseService cloudDb;

    @Autowired
    private ObjectStorageService objectStorage;

    @Autowired
    private QuotaRateLimitService quotaService;

    @Test
    void jwtPasswordHashingAndTamperRejectionWork() {
        String hash = jwtService.hashPassword("secret123");
        assertTrue(jwtService.verifyPassword("secret123", hash));
        assertFalse(jwtService.verifyPassword("wrong", hash));

        UserPrincipal u = new UserPrincipal("u_alice", "alice@studio.dev", "Alice", "user");
        String token = jwtService.issueToken(u);
        assertEquals(3, token.split("\\.").length);

        UserPrincipal parsed = jwtService.verifyToken(token).orElseThrow();
        assertEquals("u_alice", parsed.userId());
        assertEquals("alice@studio.dev", parsed.email());

        String tampered = token.substring(0, token.length() - 4) + "AAAA";
        assertTrue(jwtService.verifyToken(tampered).isEmpty());

        assertTrue(jwtService.revokeToken(token));
        assertTrue(jwtService.verifyToken(token).isEmpty());
    }

    @Test
    void loginLogoutRevokesJwtAndReturnsGuestOnReLogin() throws Exception {
        String email = "auth_flow_" + UUID.randomUUID().toString().substring(0, 6) + "@music.test";
        MvcResult reg = mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "email", email,
                                "password", "pass1234",
                                "display_name", "Auth Lifecycle Tester"
                        ))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.authenticated").value(true))
                .andReturn();
        String token1 = objectMapper.readTree(reg.getResponse().getContentAsString()).get("token").asText();

        mockMvc.perform(get("/api/auth/me").header("Authorization", "Bearer " + token1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.authenticated").value(true))
                .andExpect(jsonPath("$.user.email").value(email));

        // Server-side logout revokes token1 immediately
        mockMvc.perform(post("/api/auth/logout").header("Authorization", "Bearer " + token1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("logged_out"))
                .andExpect(jsonPath("$.authenticated").value(false))
                .andExpect(jsonPath("$.revoked").value(true));

        // Replaying logged-out token1 must return 401 Unauthorized
        mockMvc.perform(get("/api/auth/me").header("Authorization", "Bearer " + token1))
                .andExpect(status().isUnauthorized());

        // Anonymous request (no header) still accesses Hybrid Guest mode seamlessly
        mockMvc.perform(get("/api/auth/me"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.authenticated").value(false))
                .andExpect(jsonPath("$.user.user_id").value("guest"));

        // Re-login returns fresh valid token2
        MvcResult reLogin = mockMvc.perform(post("/api/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "email", email,
                                "password", "pass1234"
                        ))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.authenticated").value(true))
                .andReturn();
        String token2 = objectMapper.readTree(reLogin.getResponse().getContentAsString()).get("token").asText();
        assertNotEquals(token1, token2);

        mockMvc.perform(get("/api/auth/me").header("Authorization", "Bearer " + token2))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.authenticated").value(true))
                .andExpect(jsonPath("$.user.display_name").value("Auth Lifecycle Tester"));
    }

    @Test
    void authOwnershipCloudRehydrationQuotaAndPublishShareFlow() throws Exception {
        String aliceEmail = "alice_" + UUID.randomUUID().toString().substring(0, 6) + "@music.test";
        String bobEmail = "bob_" + UUID.randomUUID().toString().substring(0, 6) + "@music.test";

        // 1. Register Alice & reject wrong login
        MvcResult regAlice = mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "email", aliceEmail,
                                "password", "pass1234",
                                "display_name", "Alice Beatmaker"
                        ))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.authenticated").value(true))
                .andExpect(jsonPath("$.token").isNotEmpty())
                .andExpect(jsonPath("$.user.display_name").value("Alice Beatmaker"))
                .andReturn();
        String aliceToken = objectMapper.readTree(regAlice.getResponse().getContentAsString()).get("token").asText();

        mockMvc.perform(post("/api/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "email", aliceEmail,
                                "password", "wrongpass"
                        ))))
                .andExpect(status().isUnauthorized());

        // Register Bob
        MvcResult regBob = mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "email", bobEmail,
                                "password", "pass1234",
                                "display_name", "Bob"
                        ))))
                .andExpect(status().isOk())
                .andReturn();
        String bobToken = objectMapper.readTree(regBob.getResponse().getContentAsString()).get("token").asText();

        // 2. Sync Alice's private project (persists to CloudDB too)
        String pid = "proj_cloud_" + UUID.randomUUID().toString().substring(0, 8);
        ProjectState state = ProjectState.createDefault(pid, "Midnight Cloud Ballad");
        state.getConfig().setGenre("Ballad");
        state.getAnalysis().setBpm(120.0);
        state.getSongStructure().setTotalBars(2);
        state.getLyrics().setLines(List.of(new LyricLine("Chorus", 1, "Bay giữa bầu trời sao đêm nay")));
        state.getTracks().get("lead").setNotes(List.of(new MidiNote(64, 0.0, 1.0, 96, 1.0)));

        mockMvc.perform(put("/api/projects/" + pid + "/sync")
                        .header("Authorization", "Bearer " + aliceToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(state)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.title").value("Midnight Cloud Ballad"));

        // Bob cannot read, overwrite, publish, or delete Alice's private project
        mockMvc.perform(get("/api/projects/" + pid).header("Authorization", "Bearer " + bobToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(post("/api/projects/" + pid + "/publish").header("Authorization", "Bearer " + bobToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(delete("/api/projects/" + pid).header("Authorization", "Bearer " + bobToken))
                .andExpect(status().isForbidden());

        // 3. Alice deletes hot Redis/Memory cache ONLY -> CloudDB auto-rehydrates & Bob STILL gets 403!
        store.deleteProject(pid);
        assertTrue(cloudDb.findProject(pid).isPresent());
        mockMvc.perform(delete("/api/projects/" + pid).header("Authorization", "Bearer " + bobToken))
                .andExpect(status().isForbidden());
        mockMvc.perform(put("/api/projects/" + pid + "/sync")
                        .header("Authorization", "Bearer " + bobToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(state)))
                .andExpect(status().isForbidden());
        mockMvc.perform(post("/api/audio/denoise")
                        .header("Authorization", "Bearer " + bobToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"project_id\":\"" + pid + "\",\"enable_denoise\":true,\"auto_trim\":true}"))
                .andExpect(status().isForbidden());
        mockMvc.perform(post("/api/studio/auto-mix")
                        .header("Authorization", "Bearer " + bobToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"project_id\":\"" + pid + "\"}"))
                .andExpect(status().isForbidden());
        mockMvc.perform(post("/api/jobs/generate")
                        .header("Authorization", "Bearer " + bobToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"project_id\":\"" + pid + "\"}"))
                .andExpect(status().isForbidden());

        mockMvc.perform(get("/api/projects/" + pid).header("Authorization", "Bearer " + aliceToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.project_id").value(pid))
                .andExpect(jsonPath("$.title").value("Midnight Cloud Ballad"));

        // S3/ObjectStorage audio durability: even after Redis/memory cache clear, getAudioBytes rehydrates!
        String sampleAudioRef = "mem://raw/" + pid + "_s3.wav";
        byte[] sampleWav = new byte[]{'R', 'I', 'F', 'F', 36, 0, 0, 0, 'W', 'A', 'V', 'E', 1, 2, 3, 4};
        store.saveAudioBytes(sampleAudioRef, sampleWav);
        store.clearCache();
        byte[] rehydratedAudio = store.getAudioBytes(sampleAudioRef).orElseThrow();
        assertArrayEquals(sampleWav, rehydratedAudio);
        store.deleteAudioBytes(sampleAudioRef);

        // 4. Alice publishes public demo link -> GET /api/share/{slug} & /audio work anonymously
        MvcResult pubRes = mockMvc.perform(post("/api/projects/" + pid + "/publish")
                        .header("Authorization", "Bearer " + aliceToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "format", "wav",
                                "artist", "Alice Live"
                        ))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("published"))
                .andExpect(jsonPath("$.share_slug").isNotEmpty())
                .andReturn();
        JsonNode pubJson = objectMapper.readTree(pubRes.getResponse().getContentAsString());
        String slug = pubJson.get("share_slug").asText();

        // Scope filtering (?scope=mine vs ?scope=public) & Showcase search/genre filtering
        mockMvc.perform(get("/api/projects?scope=public"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total", greaterThan(0)));
        mockMvc.perform(get("/api/share?search=Midnight&genre=Ballad"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total", greaterThan(0)));

        // Remix spoofing guard: if Bob creates a new remix claiming Alice's owner_id, backend binds Bob as owner!
        String remixPid = "remix_" + UUID.randomUUID().toString().substring(0, 8);
        ProjectState bobRemix = ProjectState.createDefault(remixPid, "Bob Remix Ballad");
        bobRemix.setOwnerId(state.getOwnerId());
        MvcResult remixRes = mockMvc.perform(put("/api/projects/" + remixPid + "/sync")
                        .header("Authorization", "Bearer " + bobToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(bobRemix)))
                .andExpect(status().isOk())
                .andReturn();
        String remixOwner = objectMapper.readTree(remixRes.getResponse().getContentAsString()).get("owner_id").asText();
        assertTrue(remixOwner.startsWith("u_"));
        assertNotEquals(pubJson.get("project_state").get("owner_id").asText(), remixOwner);
        mockMvc.perform(delete("/api/projects/" + remixPid).header("Authorization", "Bearer " + bobToken))
                .andExpect(status().isOk());

        mockMvc.perform(get("/api/share"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total", greaterThan(0)))
                .andExpect(jsonPath("$.items[0].time_signature").value("4/4"))
                .andExpect(jsonPath("$.items[0].duration_sec", greaterThan(0.0)));

        mockMvc.perform(get("/api/share/" + slug))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.title").value("Midnight Cloud Ballad"))
                .andExpect(jsonPath("$.artist").value("Alice Live"))
                .andExpect(jsonPath("$.time_signature").value("4/4"))
                .andExpect(jsonPath("$.duration_sec", greaterThan(0.0)))
                .andExpect(jsonPath("$.plays_count").value(1));

        MvcResult audioStream = mockMvc.perform(get("/api/share/" + slug + "/audio"))
                .andExpect(status().isOk())
                .andReturn();
        assertTrue(audioStream.getResponse().getContentAsByteArray().length > 44);
        assertEquals("RIFF", new String(audioStream.getResponse().getContentAsByteArray(), 0, 4));

        // 5. Revoke share -> 404 on slug; re-publish then Delete project cascades to 404 on /api/share/{slug}
        mockMvc.perform(delete("/api/projects/" + pid + "/publish")
                        .header("Authorization", "Bearer " + aliceToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("unpublished"));
        mockMvc.perform(get("/api/share/" + slug))
                .andExpect(status().isNotFound());

        MvcResult pubRes2 = mockMvc.perform(post("/api/projects/" + pid + "/publish")
                        .header("Authorization", "Bearer " + aliceToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("format", "wav", "artist", "Alice Live"))))
                .andExpect(status().isOk())
                .andReturn();
        String slug2 = objectMapper.readTree(pubRes2.getResponse().getContentAsString()).get("share_slug").asText();

        // 6. Health endpoint reports Phase 8 Cloud infrastructure details
        mockMvc.perform(get("/api/health"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.cloud.database_ready").value(true))
                .andExpect(jsonPath("$.cloud.auth_mode").value("hybrid_jwt"));

        // 7. Delete Alice's published project -> cascades cleanup to public demo slug2 -> 404!
        mockMvc.perform(delete("/api/projects/" + pid).header("Authorization", "Bearer " + aliceToken))
                .andExpect(status().isOk());
        mockMvc.perform(get("/api/share/" + slug2))
                .andExpect(status().isNotFound());

        // 8. Quota rate limit enforcement (HTTP 429 when daily generate limit exceeded)
        String actorKey = "user:u_quota_test";
        UserPrincipal qp = new UserPrincipal("u_quota_test", "q@test.com", "Quota", "user");
        quotaService.resetForActor(actorKey);
        for (int i = 0; i < 30; i++) {
            quotaService.consumeGenerateQuota(qp, actorKey);
        }
        assertThrows(org.springframework.web.server.ResponseStatusException.class,
                () -> quotaService.consumeGenerateQuota(qp, actorKey));
        quotaService.resetForActor(actorKey);
        assertNotNull(objectStorage.status().get("object_storage_backend"));
    }

    @Test
    void shareDetailIncludesMetadataDurationForTimeSignaturesAndShortAnalysis() throws Exception {
        String email = "dur_" + UUID.randomUUID().toString().substring(0, 8) + "@aimusic.local";
        MvcResult regRes = mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "email", email,
                                "password", "DurationPass123",
                                "display_name", "Duration Tester"
                        ))))
                .andExpect(status().isOk())
                .andReturn();
        String token = objectMapper.readTree(regRes.getResponse().getContentAsString()).get("token").asText();

        String pid = "proj_dur_" + UUID.randomUUID().toString().substring(0, 8);
        ProjectState state = ProjectState.createDefault(pid, "Waltz Metadata Ballad");
        state.getAnalysis().setBpm(90.0);
        state.getAnalysis().setTimeSignature("3/4");
        state.getAnalysis().setBars(12);
        state.getAnalysis().setDurationSec(3.5);
        state.getSongStructure().setTotalBars(12);
        state.getTracks().get("harmony").setNotes(List.of(new MidiNote(60, 0.0, 1.0, 90, 1.0)));

        mockMvc.perform(put("/api/projects/" + pid + "/sync")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(state)))
                .andExpect(status().isOk());

        MvcResult pubRes = mockMvc.perform(post("/api/projects/" + pid + "/publish")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("format", "wav", "artist", "Duration Tester"))))
                .andExpect(status().isOk())
                .andReturn();
        String slug = objectMapper.readTree(pubRes.getResponse().getContentAsString()).get("share_slug").asText();

        // 12 bars * 3 beats/bar * (60 / 90) = 24.0s (not 3.5s from short vocal analysis)
        mockMvc.perform(get("/api/share/" + slug))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.time_signature").value("3/4"))
                .andExpect(jsonPath("$.duration_sec").value(24.0));

        // Also test 6/8 time signature on a published release
        String pid68 = "proj_dur68_" + UUID.randomUUID().toString().substring(0, 8);
        ProjectState state68 = ProjectState.createDefault(pid68, "SixEight Metadata Groove");
        state68.getAnalysis().setBpm(120.0);
        state68.getAnalysis().setTimeSignature("6/8");
        state68.getAnalysis().setBars(8);
        state68.getSongStructure().setTotalBars(8);
        state68.getTracks().get("harmony").setNotes(List.of(new MidiNote(60, 0.0, 1.0, 90, 1.0)));
        mockMvc.perform(put("/api/projects/" + pid68 + "/sync")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(state68)))
                .andExpect(status().isOk());

        MvcResult pubRes68 = mockMvc.perform(post("/api/projects/" + pid68 + "/publish")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of("format", "wav", "artist", "Duration Tester"))))
                .andExpect(status().isOk())
                .andReturn();
        String slug68 = objectMapper.readTree(pubRes68.getResponse().getContentAsString()).get("share_slug").asText();

        // 8 bars * 6 beats/bar * (60 / 120) = 24.0s
        mockMvc.perform(get("/api/share/" + slug68))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.time_signature").value("6/8"))
                .andExpect(jsonPath("$.duration_sec").value(24.0));

        mockMvc.perform(delete("/api/projects/" + pid).header("Authorization", "Bearer " + token))
                .andExpect(status().isOk());
        mockMvc.perform(delete("/api/projects/" + pid68).header("Authorization", "Bearer " + token))
                .andExpect(status().isOk());
    }
}
