package com.aimusic.studio;

import com.aimusic.studio.agents.CoachLyricistAgent;
import com.aimusic.studio.audio.JavaAudioFallbackService;
import com.aimusic.studio.cloud.ObjectStorageService;
import com.aimusic.studio.model.MasteringSettings;
import com.aimusic.studio.model.MidiNote;
import com.aimusic.studio.model.ProjectState;
import com.aimusic.studio.model.TrackState;
import com.aimusic.studio.store.ProjectStateStore;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.websocket.ContainerProvider;
import jakarta.websocket.WebSocketContainer;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.http.MediaType;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketHttpHeaders;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.client.standard.StandardWebSocketClient;
import org.springframework.web.socket.handler.TextWebSocketHandler;

import java.lang.reflect.Field;
import java.net.URI;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.function.Predicate;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@AutoConfigureMockMvc
@TestPropertySource(properties = {
        "APP_CLOUD_DATA_DIR=mem",
        "REDIS_RETRY_INTERVAL_MS=100"
})
class Phase11FxCollabCloudTests {

    @LocalServerPort
    private int port;

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private ProjectStateStore store;

    @Autowired
    private JavaAudioFallbackService audioFallback;

    @Autowired
    private ObjectStorageService objectStorage;

    private String registerUser(String prefix, String password, String displayName) throws Exception {
        String email = prefix + "_" + UUID.randomUUID().toString().substring(0, 6) + "@phase11.test";
        MvcResult res = mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "email", email,
                                "password", password,
                                "display_name", displayName
                        ))))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode json = objectMapper.readTree(res.getResponse().getContentAsString());
        return json.get("token").asText();
    }

    private record RegisteredUser(String email, String token) {}

    private RegisteredUser registerUserWithEmail(String prefix, String password, String displayName) throws Exception {
        String email = prefix + "_" + UUID.randomUUID().toString().substring(0, 6) + "@phase11.test";
        MvcResult res = mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "email", email,
                                "password", password,
                                "display_name", displayName
                        ))))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode json = objectMapper.readTree(res.getResponse().getContentAsString());
        return new RegisteredUser(email, json.get("token").asText());
    }

    @Test
    void phase11bFxRackPersistenceAndDspRenderUnderLimiterCeiling() throws Exception {
        String token = registerUser("p11b_fx", "pass1234", "FX Producer");
        String pid = "proj_p11b_" + UUID.randomUUID().toString().substring(0, 8);

        ProjectState state = ProjectState.createDefault(pid, "Phase 11B FX Rack");
        state.getSongStructure().setTotalBars(2);
        state.getAnalysis().setBpm(120.0);
        state.getAnalysis().setBars(2);

        TrackState drums = state.getTracks().get("drums");
        drums.setNotes(List.of(
                new MidiNote(36, 0.0, 0.5, 115, 1.0),
                new MidiNote(36, 1.0, 0.5, 115, 1.0),
                new MidiNote(38, 2.0, 0.5, 105, 1.0),
                new MidiNote(36, 3.0, 0.5, 115, 1.0)
        ));

        TrackState bass = state.getTracks().get("bass");
        bass.setCompRatio(3.5);
        bass.setStereoWidth(1.4);
        bass.setSidechainDuck(0.5);
        bass.setSaturation(0.4);
        bass.setNotes(List.of(
                new MidiNote(43, 0.0, 2.0, 100, 1.0),
                new MidiNote(45, 2.0, 2.0, 100, 1.0)
        ));

        TrackState lead = state.getTracks().get("lead");
        lead.setNotes(List.of(
                new MidiNote(67, 0.0, 1.0, 95, 1.0),
                new MidiNote(72, 1.5, 1.5, 100, 1.0)
        ));

        MasteringSettings mastering = state.getMastering();
        mastering.setMasterWarmth(0.35);
        mastering.setMasterStereoWidth(1.2);
        mastering.setMasterCompAmount(0.4);
        mastering.setLimiterCeilingDb(-1.0);

        mockMvc.perform(put("/api/projects/" + pid + "/sync")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(state)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.tracks.bass.comp_ratio").value(3.5))
                .andExpect(jsonPath("$.tracks.bass.stereo_width").value(1.4))
                .andExpect(jsonPath("$.tracks.bass.sidechain_duck").value(0.5))
                .andExpect(jsonPath("$.tracks.bass.saturation").value(0.4))
                .andExpect(jsonPath("$.mastering.master_warmth").value(0.35))
                .andExpect(jsonPath("$.mastering.master_stereo_width").value(1.2))
                .andExpect(jsonPath("$.mastering.master_comp_amount").value(0.4));

        ProjectState persisted = store.getProject(pid).orElseThrow();
        TrackState persistedBass = persisted.getTracks().get("bass");
        assertEquals(3.5, persistedBass.getCompRatio(), 1e-6);
        assertEquals(1.4, persistedBass.getStereoWidth(), 1e-6);
        assertEquals(0.5, persistedBass.getSidechainDuck(), 1e-6);
        assertEquals(0.4, persistedBass.getSaturation(), 1e-6);
        assertEquals(0.35, persisted.getMastering().getMasterWarmth(), 1e-6);
        assertEquals(1.2, persisted.getMastering().getMasterStereoWidth(), 1e-6);
        assertEquals(0.4, persisted.getMastering().getMasterCompAmount(), 1e-6);

        JavaAudioFallbackService.RenderedMix mix = audioFallback.renderProjectMix(
                persisted, store, "ai_mix", true, 44100
        );
        assertNotNull(mix.stereo());
        assertTrue(mix.stereo().length > 0);
        assertEquals(2, mix.stereo()[0].length);

        double sumSq = 0.0;
        for (float[] frame : mix.stereo()) {
            assertTrue(Float.isFinite(frame[0]) && Float.isFinite(frame[1]));
            sumSq += frame[0] * frame[0] + frame[1] * frame[1];
        }
        assertTrue(sumSq > 1e-3, "Rendered stereo mix should contain non-silent audio");

        double peakDb = audioFallback.peakDbfs(mix.stereo());
        assertTrue(peakDb <= -1.0 + 1e-4, "Peak dBFS must stay <= -1.0, got " + peakDb);
    }

    @Test
    void phase11cCollabMidiDeltaPersistenceTrackLockConflictAndWebRtcSignaling() throws Exception {
        String aliceToken = registerUser("p11c_alice", "pass1234", "Alice Peer");
        String bobToken = registerUser("p11c_bob", "pass1234", "Bob Peer");

        String pid = "proj_p11c_" + UUID.randomUUID().toString().substring(0, 8);
        ProjectState state = ProjectState.createDefault(pid, "Collab Midi & WebRTC");
        state.getTracks().get("lead").setNotes(List.of(new MidiNote(60, 0.0, 1.0, 90, 1.0)));

        mockMvc.perform(put("/api/projects/" + pid + "/sync")
                        .header("Authorization", "Bearer " + aliceToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(state)))
                .andExpect(status().isOk());

        MvcResult roomRes = mockMvc.perform(post("/api/studio/" + pid + "/collab/session")
                        .header("Authorization", "Bearer " + aliceToken))
                .andExpect(status().isOk())
                .andReturn();
        String roomCode = objectMapper.readTree(roomRes.getResponse().getContentAsString())
                .get("room_code").asText();

        WebSocketContainer wsContainer = ContainerProvider.getWebSocketContainer();
        wsContainer.setDefaultMaxTextMessageBufferSize(2 * 1024 * 1024);
        StandardWebSocketClient wsClient = new StandardWebSocketClient(wsContainer);
        BlockingQueue<JsonNode> peer1Inbox = new LinkedBlockingQueue<>();
        BlockingQueue<JsonNode> peer2Inbox = new LinkedBlockingQueue<>();

        WebSocketSession peer1Ws = wsClient.execute(
                new CollectingHandler(peer1Inbox),
                new WebSocketHttpHeaders(),
                URI.create("ws://127.0.0.1:" + port + "/ws/collab?projectId=" + pid + "&room=" + roomCode + "&token=" + aliceToken + "&clientId=cli_p1")
        ).get(5, TimeUnit.SECONDS);

        WebSocketSession peer2Ws = wsClient.execute(
                new CollectingHandler(peer2Inbox),
                new WebSocketHttpHeaders(),
                URI.create("ws://127.0.0.1:" + port + "/ws/collab?projectId=" + pid + "&room=" + roomCode + "&token=" + bobToken + "&clientId=cli_p2")
        ).get(5, TimeUnit.SECONDS);

        try {
            assertNotNull(waitForCondition(peer1Inbox, n -> "room_snapshot".equals(n.path("type").asText()), 5));
            assertNotNull(waitForCondition(peer2Inbox, n -> "room_snapshot".equals(n.path("type").asText()), 5));

            // 1. Peer 1 sends midi_delta (upsert) -> Peer 2 receives midi_delta & store persists note
            String upsertDelta = objectMapper.writeValueAsString(Map.of(
                    "type", "midi_delta",
                    "track_id", "lead",
                    "op", "upsert",
                    "notes", List.of(Map.of(
                            "pitch", 72,
                            "start_beat", 2.0,
                            "duration", 0.5,
                            "velocity", 104,
                            "confidence", 1.0
                    ))
            ));
            peer1Ws.sendMessage(new TextMessage(upsertDelta));

            JsonNode receivedDelta = waitForCondition(
                    peer2Inbox,
                    n -> "midi_delta".equals(n.path("type").asText())
                            && "lead".equals(n.path("track_id").asText())
                            && "upsert".equals(n.path("op").asText()),
                    5
            );
            assertNotNull(receivedDelta, "Peer 2 should receive midi_delta broadcast");
            assertEquals(72, receivedDelta.path("notes").get(0).path("pitch").asInt());

            ProjectState persisted = store.getProject(pid).orElseThrow();
            List<MidiNote> leadNotes = persisted.getTracks().get("lead").getNotes();
            assertTrue(
                    leadNotes.stream().anyMatch(n -> n.getPitch() == 72 && Math.abs(n.getStartBeat() - 2.0) < 1e-4),
                    "ProjectStateStore should persist upserted midi_delta note"
            );

            // 1b. Peer 1 sends midi_delta (delete) -> removes 60@0.0, keeping 72@2.0
            String deleteDelta = objectMapper.writeValueAsString(Map.of(
                    "type", "midi_delta",
                    "track_id", "lead",
                    "op", "delete",
                    "notes", List.of(Map.of(
                            "pitch", 60,
                            "start_beat", 0.0,
                            "duration", 1.0,
                            "velocity", 90
                    ))
            ));
            peer1Ws.sendMessage(new TextMessage(deleteDelta));
            JsonNode receivedDelete = waitForCondition(
                    peer2Inbox,
                    n -> "midi_delta".equals(n.path("type").asText())
                            && "lead".equals(n.path("track_id").asText())
                            && "delete".equals(n.path("op").asText()),
                    5
            );
            assertNotNull(receivedDelete, "Peer 2 should receive midi_delta delete broadcast");
            List<MidiNote> afterDelete = store.getProject(pid).orElseThrow().getTracks().get("lead").getNotes();
            assertEquals(1, afterDelete.size());
            assertEquals(72, afterDelete.get(0).getPitch());

            // 1c. Peer 1 sends midi_delta (replace) -> replaces track notes cleanly
            String replaceDelta = objectMapper.writeValueAsString(Map.of(
                    "type", "midi_delta",
                    "track_id", "lead",
                    "op", "replace",
                    "notes", List.of(
                            Map.of("pitch", 64, "start_beat", 1.0, "duration", 0.75, "velocity", 96, "confidence", 1.0),
                            Map.of("pitch", 67, "start_beat", 3.0, "duration", 0.5, "velocity", 88, "confidence", 1.0)
                    )
            ));
            peer1Ws.sendMessage(new TextMessage(replaceDelta));
            JsonNode receivedReplace = waitForCondition(
                    peer2Inbox,
                    n -> "midi_delta".equals(n.path("type").asText())
                            && "lead".equals(n.path("track_id").asText())
                            && "replace".equals(n.path("op").asText()),
                    5
            );
            assertNotNull(receivedReplace, "Peer 2 should receive midi_delta replace broadcast");
            List<MidiNote> afterReplace = store.getProject(pid).orElseThrow().getTracks().get("lead").getNotes();
            assertEquals(List.of(64, 67), afterReplace.stream().map(MidiNote::getPitch).toList());

            // 2. Peer 2 locks "bass", then Peer 1 tries midi_delta on locked "bass" -> error frame
            peer2Ws.sendMessage(new TextMessage("{\"type\":\"track_lock\",\"track_id\":\"bass\",\"locked\":true}"));
            JsonNode lockBroadcast = waitForCondition(
                    peer1Inbox,
                    n -> "track_locks".equals(n.path("type").asText())
                            && "cli_p2".equals(n.path("track_locks").path("bass").path("client_id").asText()),
                    5
            );
            assertNotNull(lockBroadcast, "Peer 1 should observe bass lock owned by cli_p2");

            String lockedEdit = objectMapper.writeValueAsString(Map.of(
                    "type", "midi_delta",
                    "track_id", "bass",
                    "op", "upsert",
                    "notes", List.of(Map.of(
                            "pitch", 45,
                            "start_beat", 0.0,
                            "duration", 1.0,
                            "velocity", 100
                    ))
            ));
            peer1Ws.sendMessage(new TextMessage(lockedEdit));
            JsonNode lockError = waitForCondition(peer1Inbox, n -> "error".equals(n.path("type").asText()), 5);
            assertNotNull(lockError, "Editing another peer's locked track must return an error frame");

            // 3. Peer 1 sends webrtc_signal (offer) targeting cli_p2 -> Peer 2 receives it
            String offerSignal = objectMapper.writeValueAsString(Map.of(
                    "type", "webrtc_signal",
                    "signal_type", "offer",
                    "to_client_id", "cli_p2",
                    "payload", Map.of("type", "offer", "sdp", "v=0\r\no=- 1001 2 IN IP4 127.0.0.1\r\n")
            ));
            peer1Ws.sendMessage(new TextMessage(offerSignal));

            JsonNode receivedOffer = waitForCondition(
                    peer2Inbox,
                    n -> "webrtc_signal".equals(n.path("type").asText())
                            && "offer".equals(n.path("signal_type").asText()),
                    5
            );
            assertNotNull(receivedOffer, "Peer 2 should receive targeted webrtc_signal offer");
            assertEquals("cli_p1", receivedOffer.path("client_id").asText());
            assertEquals("cli_p2", receivedOffer.path("to_client_id").asText());
            assertEquals("offer", receivedOffer.path("payload").path("type").asText());
        } finally {
            if (peer1Ws.isOpen()) peer1Ws.close(CloseStatus.NORMAL);
            if (peer2Ws.isOpen()) peer2Ws.close(CloseStatus.NORMAL);
        }
    }

    @Test
    void phase11dAccountSecurityExportHealthAndPresignedFallback() throws Exception {
        String oldPassword = "OldPassword123!";
        String newPassword = "NewPassword456!";
        RegisteredUser user = registerUserWithEmail("p11d_sec", oldPassword, "Cloud Security User");

        // 1. Change password validation (<6 chars -> 400, wrong current password -> 401, valid -> 200)
        mockMvc.perform(post("/api/auth/change-password")
                        .header("Authorization", "Bearer " + user.token())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "current_password", oldPassword,
                                "new_password", "12345"
                        ))))
                .andExpect(status().isBadRequest());

        mockMvc.perform(post("/api/auth/change-password")
                        .header("Authorization", "Bearer " + user.token())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "current_password", "WrongCurrentPass!",
                                "new_password", newPassword
                        ))))
                .andExpect(status().isUnauthorized());

        mockMvc.perform(post("/api/auth/change-password")
                        .header("Authorization", "Bearer " + user.token())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "current_password", oldPassword,
                                "new_password", newPassword
                        ))))
                .andExpect(status().isOk());

        // New password succeeds
        mockMvc.perform(post("/api/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "email", user.email(),
                                "password", newPassword
                        ))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.authenticated").value(true));

        // Old password fails with 401
        mockMvc.perform(post("/api/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "email", user.email(),
                                "password", oldPassword
                        ))))
                .andExpect(status().isUnauthorized());

        // 2. Export data: authenticated returns user/projects/quota JSON; guest returns 401
        mockMvc.perform(get("/api/auth/export-data")
                        .header("Authorization", "Bearer " + user.token()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.user.email").value(user.email()))
                .andExpect(jsonPath("$.projects").isArray())
                .andExpect(jsonPath("$.quota").isMap());

        mockMvc.perform(get("/api/auth/export-data"))
                .andExpect(status().isUnauthorized());

        // 3. Health check includes cloud.phase == "11A-11D" and cloud.oauth_providers_configured
        mockMvc.perform(get("/api/health"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.cloud.phase").value("11A-11D"))
                .andExpect(jsonPath("$.cloud.oauth_providers_configured").exists());

        // 4. ObjectStorageService.createPresignedGetUrl returns Optional.empty() cleanly in local fallback
        assertFalse(objectStorage.isS3Connected());
        Optional<String> presigned = objectStorage.createPresignedGetUrl("audio/demo-track.wav", 900);
        assertTrue(presigned.isEmpty(), "Local fallback must return empty Optional from createPresignedGetUrl");

        // 5. CoachLyricistAgent declares all 30 Phase 1-11 tools
        Field toolDeclField = CoachLyricistAgent.class.getDeclaredField("TOOL_DECLARATIONS");
        toolDeclField.setAccessible(true);
        List<?> toolDeclarations = (List<?>) toolDeclField.get(null);
        assertEquals(30, toolDeclarations.size());
    }

    @Test
    void phase11p0OauthDevRejectsImpersonatingArbitraryVictimEmails() throws Exception {
        RegisteredUser victim = registerUserWithEmail("p11p0_victim", "Pass1234!", "Victim Account");

        // 1. Reject impersonating an existing password-registered user's email
        mockMvc.perform(post("/api/auth/oauth/dev")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "provider", "google",
                                "email", victim.email()
                        ))))
                .andExpect(status().isForbidden());

        // 2. Reject impersonating arbitrary custom emails via dev sandbox endpoint
        String arbitraryEmail = "arbitrary_" + UUID.randomUUID().toString().substring(0, 6) + "@victim.test";
        mockMvc.perform(post("/api/auth/oauth/dev")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "provider", "github",
                                "email", arbitraryEmail
                        ))))
                .andExpect(status().isForbidden());

        // 3. Default local sandbox login (without custom email override) succeeds
        mockMvc.perform(post("/api/auth/oauth/dev")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "provider", "google"
                        ))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.authenticated").value(true));
    }

    @Test
    void phase11p0CrossTenantMemIdorAnalyzeAndSeparateStemsRejected() throws Exception {
        String aliceToken = registerUser("p11p0_alice", "Pass1234!", "Alice Owner");
        String bobToken = registerUser("p11p0_bob", "Pass1234!", "Bob Attacker");

        String alicePid = "proj_alice_" + UUID.randomUUID().toString().substring(0, 8);
        String aliceRef = "mem://raw/" + alicePid + ".wav";
        byte[] dummyWav = audioFallback.encodeWavStereo(new float[4410][2], 44100);
        store.saveAudioBytes(aliceRef, dummyWav);

        ProjectState aliceState = ProjectState.createDefault(alicePid, "Alice Private Audio");
        aliceState.setVisibility("private");
        aliceState.getAudioAssets().setRawInputRef(aliceRef);
        mockMvc.perform(put("/api/projects/" + alicePid + "/sync")
                        .header("Authorization", "Bearer " + aliceToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(aliceState)))
                .andExpect(status().isOk());

        String bobPid = "proj_bob_" + UUID.randomUUID().toString().substring(0, 8);
        ProjectState bobState = ProjectState.createDefault(bobPid, "Bob Project");
        bobState.setVisibility("private");
        mockMvc.perform(put("/api/projects/" + bobPid + "/sync")
                        .header("Authorization", "Bearer " + bobToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(bobState)))
                .andExpect(status().isOk());

        // Bob must not read Alice's mem:// audio ref via /api/audio/analyze
        mockMvc.perform(post("/api/audio/analyze")
                        .header("Authorization", "Bearer " + bobToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "project_id", bobPid,
                                "source_ref", aliceRef
                        ))))
                .andExpect(status().isForbidden());

        // Bob must not read Alice's mem:// audio ref via /api/studio/separate-stems
        mockMvc.perform(post("/api/studio/separate-stems")
                        .header("Authorization", "Bearer " + bobToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "project_id", bobPid,
                                "source_ref", aliceRef
                        ))))
                .andExpect(status().isForbidden());
    }

    @Test
    void phase11p0SyncProjectRejectsTotalBarsOver256() throws Exception {
        String token = registerUser("p11p0_bars", "Pass1234!", "Bars Guard");
        String pid = "proj_bars_" + UUID.randomUUID().toString().substring(0, 8);
        ProjectState state = ProjectState.createDefault(pid, "Too Many Bars");
        state.getSongStructure().setTotalBars(257);

        mockMvc.perform(put("/api/projects/" + pid + "/sync")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(state)))
                .andExpect(status().isBadRequest());
    }

    @Test
    void phase11p0SettingsCacheClearPreservesCancelFlagsAndEnforcesAccess() throws Exception {
        String token = registerUser("p11p0_cache", "Pass1234!", "Cache Operator");
        String jobId = "job_cancel_keep_" + UUID.randomUUID().toString().substring(0, 8);
        String tempRef = "mem://raw/tmp_" + UUID.randomUUID().toString().substring(0, 8) + ".wav";

        store.saveAudioBytes(tempRef, new byte[]{1, 2, 3, 4});
        store.setJob(jobId, Map.of("job_id", jobId, "status", "running", "owner_id", "u_test"), 3600);
        store.setCancelFlag(jobId, 3600);
        assertTrue(store.isCancelled(jobId));

        // Guest request forwarded from a non-loopback address is rejected with 403
        mockMvc.perform(post("/api/settings/cache/clear")
                        .header("X-Forwarded-For", "203.0.113.50"))
                .andExpect(status().isForbidden());

        MvcResult clearRes = mockMvc.perform(post("/api/settings/cache/clear")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("cleared"))
                .andReturn();
        JsonNode clearJson = objectMapper.readTree(clearRes.getResponse().getContentAsString());
        assertTrue(clearJson.path("cleared_audio").asInt(0) >= 1,
                "Temporary audio cache entries should be cleared");

        assertTrue(store.isCancelled(jobId), "Active job cancellation flags must survive cache clear");
        assertTrue(store.getJob(jobId).isPresent(), "Active job records must survive cache clear");
    }

    private JsonNode waitForCondition(
            BlockingQueue<JsonNode> q,
            Predicate<JsonNode> pred,
            long seconds
    ) throws InterruptedException {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(seconds);
        while (System.nanoTime() < deadline) {
            long remMs = TimeUnit.NANOSECONDS.toMillis(deadline - System.nanoTime());
            if (remMs <= 0) break;
            JsonNode next = q.poll(Math.min(remMs, 250), TimeUnit.MILLISECONDS);
            if (next != null && pred.test(next)) return next;
        }
        return null;
    }

    private class CollectingHandler extends TextWebSocketHandler {
        private final BlockingQueue<JsonNode> inbox;

        CollectingHandler(BlockingQueue<JsonNode> inbox) {
            this.inbox = inbox;
        }

        @Override
        protected void handleTextMessage(WebSocketSession session, TextMessage message) throws Exception {
            inbox.offer(objectMapper.readTree(message.getPayload()));
        }
    }
}
