package com.aimusic.studio.collab;

import com.aimusic.studio.cloud.CloudProjectAccessService;
import com.aimusic.studio.cloud.JwtService;
import com.aimusic.studio.cloud.UserPrincipal;
import com.aimusic.studio.model.MidiNote;
import com.aimusic.studio.model.ProjectState;
import com.aimusic.studio.model.TrackState;
import com.aimusic.studio.store.ProjectStateStore;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.handler.TextWebSocketHandler;
import org.springframework.web.util.UriComponentsBuilder;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;

/**
 * WebSocket handler for /ws/collab dispatching realtime studio frames through a Strategy handler map
 * covering presence, cursor tracking, soft track locks, room chat, transport cues, and ProjectState sync.
 */
@Component
public class CollabWebSocketHandler extends TextWebSocketHandler {

    @FunctionalInterface
    private interface FrameHandler {
        void handle(WebSocketSession session, SessionContext ctx, Map<String, Object> msg);
    }

    private record SessionContext(String projectId, String clientId, String userId, String displayName, String role) {}

    private record NoteKey(long startBeatsMilli, int pitch) {
        static NoteKey of(MidiNote note) {
            return new NoteKey(Math.round(note.getStartBeat() * 1000.0), note.getPitch());
        }
    }

    private static final Set<String> SUPPORTED_SIGNAL_TYPES = Set.of("offer", "answer", "ice", "voice_state");
    private static final Pattern VALID_TRACK_ID = Pattern.compile("^[a-z0-9_-]{1,40}$");
    private static final int MAX_MIDI_DELTA_NOTES = 4096;
    private static final int MAX_WEBRTC_PAYLOAD_BYTES = 32 * 1024;

    private final CollabRoomService roomService;
    private final JwtService jwtService;
    private final CloudProjectAccessService projectAccess;
    private final ProjectStateStore store;
    private final ObjectMapper objectMapper;
    private final ConcurrentHashMap<String, SessionContext> sessionContexts = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, Object> projectSyncLocks = new ConcurrentHashMap<>();
    private final Map<String, FrameHandler> frameHandlers;

    public CollabWebSocketHandler(
            CollabRoomService roomService,
            JwtService jwtService,
            CloudProjectAccessService projectAccess,
            ProjectStateStore store,
            ObjectMapper objectMapper
    ) {
        this.roomService = roomService;
        this.jwtService = jwtService;
        this.projectAccess = projectAccess;
        this.store = store;
        this.objectMapper = objectMapper;
        if (this.roomService != null) {
            this.roomService.onRoomClosed(projectSyncLocks::remove);
        }
        this.frameHandlers = Map.of(
                "ping", (session, ctx, msg) -> roomService.sendDirect(session, Map.of("type", "pong")),
                "cursor", this::handleCursorFrame,
                "track_lock", this::handleTrackLockFrame,
                "room_chat", this::handleRoomChatFrame,
                "transport_cue", this::handleTransportCueFrame,
                "state_sync", this::handleStateSyncFrame,
                "midi_delta", this::handleMidiDeltaFrame,
                "webrtc_signal", this::handleWebRtcSignalFrame
        );
    }

    @Override
    public void afterConnectionEstablished(WebSocketSession session) throws Exception {
        session.setTextMessageSizeLimit(2 * 1024 * 1024);
        session.setBinaryMessageSizeLimit(2 * 1024 * 1024);
        if (session.getUri() == null) {
            session.close(CloseStatus.BAD_DATA);
            return;
        }
        Map<String, String> params = UriComponentsBuilder.fromUri(session.getUri()).build().getQueryParams().toSingleValueMap();
        String projectId = trimOrNull(params.get("projectId"));
        String roomCode = trimOrNull(params.get("room"));
        String token = trimOrNull(params.get("token"));
        String reqClientId = trimOrNull(params.get("clientId"));
        String reqDisplayName = trimOrNull(params.get("displayName"));

        if (projectId == null) {
            roomService.sendDirect(session, Map.of("type", "error", "detail", "Missing projectId parameter."));
            session.close(CloseStatus.BAD_DATA);
            return;
        }

        UserPrincipal principal = UserPrincipal.GUEST;
        if (token != null) {
            Optional<UserPrincipal> verified = jwtService.verifyToken(token);
            if (verified.isEmpty()) {
                roomService.sendDirect(session, Map.of("type", "error", "detail", "Invalid or revoked JWT token."));
                session.close(CloseStatus.POLICY_VIOLATION);
                return;
            }
            principal = verified.get();
        }

        Optional<ProjectState> existing = projectAccess.findOrRehydrate(projectId);
        Optional<CollabRoomService.RoomState> existingRoom = roomService.findRoom(projectId);
        String ownerId = existing.map(ProjectState::getOwnerId)
                .or(() -> existingRoom.map(r -> r.ownerId))
                .orElse(principal.isGuest() ? "guest" : principal.userId());
        boolean isOwner = !principal.isGuest() && ownerId != null && ownerId.equals(principal.userId());
        boolean hasInvite = roomService.isValidInvite(projectId, roomCode);

        if (ownerId != null && ownerId.startsWith("u_") && !isOwner && !hasInvite) {
            roomService.sendDirect(session, Map.of("type", "error", "detail", "Valid collaboration invite required for private cloud session."));
            session.close(CloseStatus.POLICY_VIOLATION);
            return;
        }
        if (roomCode != null && !hasInvite && !isOwner) {
            roomService.sendDirect(session, Map.of("type", "error", "detail", "Collaboration room code is invalid or expired."));
            session.close(CloseStatus.POLICY_VIOLATION);
            return;
        }

        String requestedClientId = reqClientId != null ? reqClientId : "cli_" + UUID.randomUUID().toString().replace("-", "").substring(0, 8);
        String effectiveName = !principal.isGuest()
                ? principal.displayName()
                : (reqDisplayName != null ? reqDisplayName : "Guest Studio");

        CollabRoomService.PeerPresence peer = roomService.joinPeer(
                projectId,
                ownerId,
                requestedClientId,
                principal.userId(),
                effectiveName,
                principal.role(),
                session
        );
        String assignedClientId = peer.clientId;
        sessionContexts.put(session.getId(), new SessionContext(projectId, assignedClientId, principal.userId(), effectiveName, principal.role()));

        Map<String, Object> snapshot = new LinkedHashMap<>();
        snapshot.put("type", "room_snapshot");
        snapshot.put("project_id", projectId);
        snapshot.put("client_id", assignedClientId);
        snapshot.put("self", peer.toMap());
        snapshot.put("members", roomService.listMembers(projectId));
        snapshot.put("track_locks", roomService.listTrackLocks(projectId));
        snapshot.put("chat_history", roomService.listChatHistory(projectId));
        snapshot.put("revision", roomService.findRoom(projectId).map(r -> r.revision.get()).orElse(1L));
        roomService.sendDirect(session, snapshot);

        roomService.broadcast(projectId, Map.of(
                "type", "presence",
                "project_id", projectId,
                "members", roomService.listMembers(projectId)
        ), session.getId());
    }

    @Override
    protected void handleTextMessage(WebSocketSession session, TextMessage message) {
        SessionContext ctx = sessionContexts.get(session.getId());
        if (ctx == null) return;
        Map<String, Object> msg;
        try {
            msg = objectMapper.readValue(message.getPayload(), new TypeReference<>() {});
        } catch (Exception ex) {
            return;
        }
        String type = msg.get("type") != null ? msg.get("type").toString() : "";
        FrameHandler handler = frameHandlers.get(type);
        if (handler != null) {
            handler.handle(session, ctx, msg);
        }
    }

    private void handleCursorFrame(WebSocketSession session, SessionContext ctx, Map<String, Object> msg) {
        roomService.findRoom(ctx.projectId()).ifPresent(room -> {
            CollabRoomService.PeerPresence p = room.peers.get(session.getId());
            if (p != null) {
                if (msg.get("bar") instanceof Number n) p.bar = Math.max(1, n.intValue());
                if (msg.get("track_id") instanceof String t && !t.isBlank()) p.trackId = t;
                if (msg.get("active_tab") instanceof String tab && !tab.isBlank()) p.activeTab = tab;
            }
        });
        roomService.broadcast(ctx.projectId(), Map.of(
                "type", "presence",
                "project_id", ctx.projectId(),
                "members", roomService.listMembers(ctx.projectId())
        ), null);
    }

    private void handleTrackLockFrame(WebSocketSession session, SessionContext ctx, Map<String, Object> msg) {
        String trackId = msg.get("track_id") instanceof String s ? s.trim() : "";
        if (!VALID_TRACK_ID.matcher(trackId).matches()) {
            roomService.sendDirect(session, Map.of("type", "error", "detail", "Invalid track_id for track_lock."));
            return;
        }
        boolean locked = Boolean.TRUE.equals(msg.get("locked"));
        roomService.findRoom(ctx.projectId()).ifPresent(room -> {
            CollabRoomService.PeerPresence peer = room.peers.get(session.getId());
            if (peer == null) return;
            Optional<String> err = roomService.trySetTrackLock(ctx.projectId(), peer, trackId, locked);
            if (err.isPresent()) {
                roomService.sendDirect(session, Map.of("type", "error", "detail", err.get()));
            } else {
                roomService.broadcast(ctx.projectId(), Map.of(
                        "type", "track_locks",
                        "project_id", ctx.projectId(),
                        "track_locks", roomService.listTrackLocks(ctx.projectId())
                ), null);
            }
        });
    }

    private void handleRoomChatFrame(WebSocketSession session, SessionContext ctx, Map<String, Object> msg) {
        String rawText = msg.get("text") instanceof String s ? s.trim() : "";
        if (rawText.isBlank()) return;
        if (rawText.length() > 400) rawText = rawText.substring(0, 400);
        final String safeText = rawText;
        roomService.findRoom(ctx.projectId()).ifPresent(room -> {
            CollabRoomService.PeerPresence peer = room.peers.get(session.getId());
            if (peer == null) return;
            Map<String, Object> chatMsg = roomService.appendChatMessage(ctx.projectId(), peer, safeText);
            roomService.broadcast(ctx.projectId(), Map.of(
                    "type", "room_chat",
                    "project_id", ctx.projectId(),
                    "message", chatMsg
            ), null);
        });
    }

    private void handleTransportCueFrame(WebSocketSession session, SessionContext ctx, Map<String, Object> msg) {
        Map<String, Object> cue = new LinkedHashMap<>();
        cue.put("type", "transport_cue");
        cue.put("project_id", ctx.projectId());
        cue.put("client_id", ctx.clientId());
        cue.put("display_name", ctx.displayName());
        cue.put("playing", Boolean.TRUE.equals(msg.get("playing")));
        if (msg.get("bar") instanceof Number n) cue.put("bar", n.intValue());
        roomService.broadcast(ctx.projectId(), cue, session.getId());
    }

    private void handleStateSyncFrame(WebSocketSession session, SessionContext ctx, Map<String, Object> msg) {
        Object stateObj = msg.get("state");
        if (stateObj == null) return;
        try {
            ProjectState incoming = objectMapper.convertValue(stateObj, ProjectState.class);
            if (incoming == null) {
                roomService.sendDirect(session, Map.of("type", "error", "detail", "Invalid state_sync payload."));
                return;
            }
            Object lock = projectSyncLocks.computeIfAbsent(ctx.projectId(), k -> new Object());
            long rev;
            ProjectState saved;
            synchronized (lock) {
                Optional<CollabRoomService.RoomState> roomOpt = roomService.findRoom(ctx.projectId());
                if (roomOpt.isEmpty() || !roomOpt.get().peers.containsKey(session.getId())) {
                    roomService.sendDirect(session, Map.of(
                            "type", "error",
                            "detail", "Collaboration session is no longer active in this room."
                    ));
                    return;
                }
                Optional<ProjectState> existing = projectAccess.findOrRehydrate(ctx.projectId());
                Map<String, Object> locks = roomService.listTrackLocks(ctx.projectId());
                incoming.setProjectId(ctx.projectId());
                if (existing.isPresent()) {
                    ProjectState prev = existing.get();
                    incoming.setOwnerId(prev.getOwnerId());
                    incoming.setVisibility(prev.getVisibility());
                    incoming.setShareSlug(prev.getShareSlug());
                    incoming.setPublishedAt(prev.getPublishedAt());
                    preserveLockedTracks(incoming, prev.getTracks(), locks, ctx.clientId());
                } else {
                    initFallbackMetadata(incoming, ctx);
                    preserveLockedTracks(incoming, null, locks, ctx.clientId());
                }
                rev = roomService.bumpRevision(ctx.projectId());
                saved = store.saveProject(incoming);
                projectAccess.mirrorToCloud(saved, null);
                Map<String, Object> out = new LinkedHashMap<>();
                out.put("type", "state_sync");
                out.put("project_id", ctx.projectId());
                out.put("client_id", ctx.clientId());
                out.put("display_name", ctx.displayName());
                out.put("revision", rev);
                out.put("state", saved);
                roomService.broadcast(ctx.projectId(), out, session.getId());
            }
        } catch (Exception ex) {
            roomService.sendDirect(session, Map.of("type", "error", "detail", "Invalid state_sync payload."));
        }
    }

    /**
     * Applies sub-note MIDI deltas (upsert, delete, replace) to a single track while
     * enforcing soft track locks, bumping room revision, persisting state, and broadcasting.
     */
    private void handleMidiDeltaFrame(WebSocketSession session, SessionContext ctx, Map<String, Object> msg) {
        String trackId = trimOrNull(msg.get("track_id") instanceof String s ? s : null);
        if (trackId == null || !VALID_TRACK_ID.matcher(trackId).matches()) {
            roomService.sendDirect(session, Map.of("type", "error", "detail", "Invalid track_id for midi_delta."));
            return;
        }
        String rawOp = trimOrNull(msg.get("op") instanceof String s ? s : null);
        String op = rawOp != null ? rawOp.toLowerCase(Locale.ROOT) : "upsert";
        if (!"upsert".equals(op) && !"delete".equals(op) && !"replace".equals(op)) {
            roomService.sendDirect(session, Map.of("type", "error", "detail", "Unsupported midi_delta op: " + op));
            return;
        }
        List<MidiNote> rawNotes;
        try {
            Object notesObj = msg.get("notes");
            rawNotes = notesObj != null
                    ? objectMapper.convertValue(notesObj, new TypeReference<>() {})
                    : List.of();
        } catch (Exception ex) {
            roomService.sendDirect(session, Map.of("type", "error", "detail", "Invalid midi_delta notes payload."));
            return;
        }
        if (rawNotes != null && rawNotes.size() > MAX_MIDI_DELTA_NOTES) {
            roomService.sendDirect(session, Map.of("type", "error", "detail", "midi_delta notes exceeds max 4096."));
            return;
        }
        List<MidiNote> incomingNotes = new ArrayList<>();
        if (rawNotes != null) {
            for (MidiNote n : rawNotes) {
                if (n != null) incomingNotes.add(n);
            }
        }
        if (incomingNotes.isEmpty() && !"replace".equals(op)) {
            return;
        }

        Object lock = projectSyncLocks.computeIfAbsent(ctx.projectId(), k -> new Object());
        synchronized (lock) {
            Optional<CollabRoomService.RoomState> roomOpt = roomService.findRoom(ctx.projectId());
            if (roomOpt.isEmpty() || !roomOpt.get().peers.containsKey(session.getId())) {
                roomService.sendDirect(session, Map.of(
                        "type", "error",
                        "detail", "Collaboration session is no longer active in this room."
                ));
                return;
            }
            CollabRoomService.TrackLockInfo trackLock = roomOpt.get().trackLocks.get(trackId);
            if (trackLock != null && !trackLock.clientId().equals(ctx.clientId())) {
                roomService.sendDirect(session, Map.of(
                        "type", "error",
                        "detail", "Track '" + trackId + "' đang được khóa bởi " + trackLock.displayName() + "."
                ));
                return;
            }

            ProjectState state = projectAccess.findOrRehydrate(ctx.projectId()).orElseGet(() -> {
                ProjectState created = ProjectState.createDefault(ctx.projectId(), null);
                initFallbackMetadata(created, ctx);
                return created;
            });
            Map<String, TrackState> tracks = state.getTracks();
            if (tracks == null) {
                tracks = ProjectState.defaultTracks();
                state.setTracks(tracks);
            }
            TrackState track = tracks.computeIfAbsent(trackId, k -> TrackState.midiTrack("grand_piano", 0.85, 0.0));
            if (!"midi".equalsIgnoreCase(track.getType())) {
                roomService.sendDirect(session, Map.of(
                        "type", "error",
                        "detail", "Track '" + trackId + "' is not a MIDI track."
                ));
                return;
            }
            if (track.isLocked()) {
                roomService.sendDirect(session, Map.of(
                        "type", "error",
                        "detail", "Track '" + trackId + "' is locked."
                ));
                return;
            }
            applyMidiDelta(track, op, incomingNotes);

            long rev = roomService.bumpRevision(ctx.projectId());
            ProjectState saved = store.saveProject(state);
            projectAccess.mirrorToCloud(saved, null);

            Map<String, Object> out = new LinkedHashMap<>();
            out.put("type", "midi_delta");
            out.put("project_id", ctx.projectId());
            out.put("client_id", ctx.clientId());
            out.put("display_name", ctx.displayName());
            out.put("revision", rev);
            out.put("track_id", trackId);
            out.put("op", op);
            out.put("notes", incomingNotes);
            roomService.broadcast(ctx.projectId(), out, session.getId());
        }
    }

    /**
     * Relays WebRTC SDP/ICE and voice presence signaling frames either directly to
     * target to_client_id (never falling back to broadcast) or broadcast for untargeted frames.
     */
    private void handleWebRtcSignalFrame(WebSocketSession session, SessionContext ctx, Map<String, Object> msg) {
        String rawSignal = trimOrNull(msg.get("signal_type") instanceof String s ? s : null);
        if (rawSignal == null) {
            roomService.sendDirect(session, Map.of("type", "error", "detail", "Missing signal_type for webrtc_signal."));
            return;
        }
        String signalType = rawSignal.toLowerCase(Locale.ROOT);
        if (!SUPPORTED_SIGNAL_TYPES.contains(signalType)) {
            roomService.sendDirect(session, Map.of("type", "error", "detail", "Unsupported webrtc_signal signal_type: " + rawSignal));
            return;
        }
        String toClientId = trimOrNull(msg.get("to_client_id") instanceof String s ? s : null);
        if (toClientId != null && toClientId.equals(ctx.clientId())) {
            roomService.sendDirect(session, Map.of("type", "error", "detail", "Cannot target self with webrtc_signal."));
            return;
        }
        Object payload = msg.get("payload");
        if (payload != null) {
            try {
                byte[] payloadBytes = objectMapper.writeValueAsBytes(payload);
                if (payloadBytes.length > MAX_WEBRTC_PAYLOAD_BYTES) {
                    roomService.sendDirect(session, Map.of("type", "error", "detail", "webrtc_signal payload exceeds 32 KB limit."));
                    return;
                }
            } catch (Exception ex) {
                roomService.sendDirect(session, Map.of("type", "error", "detail", "Invalid webrtc_signal payload."));
                return;
            }
        }

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("type", "webrtc_signal");
        out.put("project_id", ctx.projectId());
        out.put("client_id", ctx.clientId());
        out.put("display_name", ctx.displayName());
        out.put("signal_type", signalType);
        out.put("to_client_id", toClientId);
        out.put("payload", payload);

        if (toClientId != null) {
            if (!roomService.sendToClient(ctx.projectId(), toClientId, out)) {
                roomService.sendDirect(session, Map.of("type", "error", "detail", "Target peer not found in room: " + toClientId));
            }
            return;
        }
        roomService.broadcast(ctx.projectId(), out, session.getId());
    }

    private static void applyMidiDelta(TrackState track, String op, List<MidiNote> incomingNotes) {
        List<MidiNote> current = track.getNotes() != null ? track.getNotes() : List.of();
        switch (op) {
            case "replace" -> {
                List<MidiNote> next = new ArrayList<>(incomingNotes.size());
                for (MidiNote n : incomingNotes) {
                    if (n != null) next.add(n.copy());
                }
                track.setNotes(next);
            }
            case "delete" -> {
                Set<NoteKey> toDelete = new HashSet<>();
                for (MidiNote n : incomingNotes) {
                    if (n != null) toDelete.add(NoteKey.of(n));
                }
                List<MidiNote> remaining = new ArrayList<>(current.size());
                for (MidiNote existing : current) {
                    if (existing != null && !toDelete.contains(NoteKey.of(existing))) {
                        remaining.add(existing);
                    }
                }
                track.setNotes(remaining);
            }
            default -> {
                Map<NoteKey, MidiNote> merged = new LinkedHashMap<>();
                for (MidiNote existing : current) {
                    if (existing != null) merged.put(NoteKey.of(existing), existing);
                }
                for (MidiNote incoming : incomingNotes) {
                    if (incoming != null) merged.put(NoteKey.of(incoming), incoming.copy());
                }
                track.setNotes(new ArrayList<>(merged.values()));
            }
        }
    }

    private static void preserveLockedTracks(
            ProjectState target,
            Map<String, TrackState> prevTracks,
            Map<String, Object> locks,
            String actorClientId
    ) {
        boolean hasPrevTracks = prevTracks != null && !prevTracks.isEmpty();
        boolean hasSoftLocks = locks != null && !locks.isEmpty();
        if (!hasPrevTracks && !hasSoftLocks) return;
        Map<String, TrackState> targetTracks = target.getTracks();
        if (targetTracks == null) {
            targetTracks = new LinkedHashMap<>();
            target.setTracks(targetTracks);
        }
        if (hasPrevTracks) {
            for (Map.Entry<String, TrackState> entry : prevTracks.entrySet()) {
                TrackState prevTrack = entry.getValue();
                if (prevTrack != null && prevTrack.isLocked()) {
                    targetTracks.put(entry.getKey(), prevTrack);
                }
            }
        }
        if (!hasSoftLocks) return;
        for (Map.Entry<String, Object> entry : locks.entrySet()) {
            String trackId = entry.getKey();
            if (!(entry.getValue() instanceof Map<?, ?> lockInfo)) continue;
            Object lockClientObj = lockInfo.get("client_id");
            String lockClientId = lockClientObj != null ? lockClientObj.toString() : "";
            if (!actorClientId.equals(lockClientId)) {
                if (prevTracks != null && prevTracks.containsKey(trackId)) {
                    targetTracks.put(trackId, prevTracks.get(trackId));
                } else {
                    targetTracks.remove(trackId);
                }
            }
        }
    }

    private void initFallbackMetadata(ProjectState state, SessionContext ctx) {
        String roomOwner = roomService.findRoom(ctx.projectId())
                .map(r -> r.ownerId)
                .filter(o -> o != null && !o.isBlank())
                .orElse("guest");
        String fallbackOwner = roomOwner.startsWith("u_") ? roomOwner : "guest";
        state.setOwnerId(fallbackOwner);
        state.setVisibility("private");
        state.setShareSlug(null);
        state.setPublishedAt(null);
    }

    @Override
    public void afterConnectionClosed(WebSocketSession session, CloseStatus status) {
        SessionContext ctx = sessionContexts.remove(session.getId());
        if (ctx != null) {
            roomService.leavePeer(ctx.projectId(), session.getId());
            roomService.broadcast(ctx.projectId(), Map.of(
                    "type", "presence",
                    "project_id", ctx.projectId(),
                    "members", roomService.listMembers(ctx.projectId())
            ), session.getId());
            roomService.broadcast(ctx.projectId(), Map.of(
                    "type", "track_locks",
                    "project_id", ctx.projectId(),
                    "track_locks", roomService.listTrackLocks(ctx.projectId())
            ), session.getId());
        }
    }

    private static String trimOrNull(String v) {
        return (v != null && !v.isBlank()) ? v.trim() : null;
    }
}
