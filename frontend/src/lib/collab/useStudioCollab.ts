import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  addStudioBarComment,
  buildCollabWsUrl,
  closeCollabSession,
  createProjectVersion,
  deleteProjectVersion,
  deleteStudioBarComment,
  enableCollabSession,
  getCollabSession,
  listProjectVersions,
  listStudioBarComments,
  restoreProjectVersion,
  toggleStudioBarCommentResolved,
} from '@/lib/api/client';
import { mergeMidiDeltaNotes, type MidiDeltaOp } from '@/lib/music/fxHelpers';
import type {
  CollabChatMessage,
  CollabPeerPresence,
  CollabTrackLock,
  MidiNote,
  ProjectState,
  ProjectVersionSummary,
  StudioBarComment,
} from '@/types/project';

export type { MidiDeltaOp };

const VOICE_ICE_SERVERS: RTCConfiguration = {
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
};

interface UseStudioCollabOptions {
  project: ProjectState;
  displayName: string;
  collabCodeFromUrl: string | null;
  disableCollabFetch?: boolean;
  panelOpen: boolean;
  currentBar: number;
  activeTab: string;
  activeTrack: string;
  onRemoteState: (state: ProjectState, fromName?: string) => void;
}

export function useStudioCollab({
  project,
  displayName,
  collabCodeFromUrl,
  disableCollabFetch = false,
  panelOpen,
  currentBar,
  activeTab,
  activeTrack,
  onRemoteState,
}: UseStudioCollabOptions) {
  const clientId = useMemo(
    () => `cli_${Math.random().toString(36).slice(2, 10)}`,
    []
  );
  const [wsConnected, setWsConnected] = useState(false);
  const [roomCode, setRoomCode] = useState<string | null>(collabCodeFromUrl);
  const [peers, setPeers] = useState<CollabPeerPresence[]>([]);
  const [trackLocks, setTrackLocks] = useState<Record<string, CollabTrackLock>>({});
  const [chatMessages, setChatMessages] = useState<CollabChatMessage[]>([]);
  const [barComments, setBarComments] = useState<StudioBarComment[]>([]);
  const [versions, setVersions] = useState<ProjectVersionSummary[]>([]);
  const [versionsBusy, setVersionsBusy] = useState(false);
  const [lastSyncNotice, setLastSyncNotice] = useState<string | null>(null);
  const [collabError, setCollabError] = useState<string | null>(null);
  const [reconnectSeq, setReconnectSeq] = useState(0);
  const [voiceJoined, setVoiceJoined] = useState(false);
  const [voiceMuted, setVoiceMuted] = useState(false);
  const [voicePeers, setVoicePeers] = useState<string[]>([]);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const roomClosedRef = useRef(false);

  const wsRef = useRef<WebSocket | null>(null);
  const syncTimerRef = useRef<number | null>(null);
  const pendingSyncStateRef = useRef<ProjectState | null>(null);
  const applyingRemoteRef = useRef(false);
  const remoteApplyTimerRef = useRef<number | null>(null);
  const remoteApplyTokenRef = useRef(0);
  const mountedRef = useRef(true);
  const inFlightVoiceJoinRef = useRef(false);
  const voiceJoinCancelledRef = useRef(false);
  const onRemoteStateRef = useRef(onRemoteState);
  onRemoteStateRef.current = onRemoteState;
  const projectIdRef = useRef(project.project_id);
  projectIdRef.current = project.project_id;
  const projectRef = useRef(project);
  projectRef.current = project;
  const peersRef = useRef<CollabPeerPresence[]>([]);
  peersRef.current = peers;
  const voicePeersRef = useRef<string[]>([]);
  voicePeersRef.current = voicePeers;
  const voiceJoinedRef = useRef(false);
  const localStreamRef = useRef<MediaStream | null>(null);
  const peerConnectionsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const remoteAudioElsRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  const pendingIceRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());

  const runWithRemoteApply = useCallback((fn: () => void) => {
    const token = ++remoteApplyTokenRef.current;
    if (remoteApplyTimerRef.current !== null) {
      window.clearTimeout(remoteApplyTimerRef.current);
      remoteApplyTimerRef.current = null;
    }
    applyingRemoteRef.current = true;
    try {
      fn();
    } finally {
      remoteApplyTimerRef.current = window.setTimeout(() => {
        if (remoteApplyTokenRef.current === token) {
          applyingRemoteRef.current = false;
          remoteApplyTimerRef.current = null;
        }
      }, 80);
    }
  }, []);

  const sendVoiceSignal = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'webrtc_signal', ...payload }));
    }
  }, []);

  const cleanupPeerVoice = useCallback((peerId: string, expectedPc?: RTCPeerConnection) => {
    const pc = peerConnectionsRef.current.get(peerId);
    if (expectedPc && pc !== expectedPc) {
      return;
    }
    if (pc) {
      pc.onicecandidate = null;
      pc.ontrack = null;
      pc.onconnectionstatechange = null;
      pc.close();
      peerConnectionsRef.current.delete(peerId);
    }
    const audioEl = remoteAudioElsRef.current.get(peerId);
    if (audioEl) {
      audioEl.pause();
      audioEl.srcObject = null;
      audioEl.remove();
      remoteAudioElsRef.current.delete(peerId);
    }
    pendingIceRef.current.delete(peerId);
    setVoicePeers((prev) => (prev.includes(peerId) ? prev.filter((id) => id !== peerId) : prev));
  }, []);

  const cleanupAllVoice = useCallback(
    (notifyRoom: boolean) => {
      voiceJoinCancelledRef.current = true;
      if (notifyRoom && voiceJoinedRef.current) {
        sendVoiceSignal({ signal_type: 'voice_state', payload: { joined: false } });
      }
      for (const peerId of Array.from(peerConnectionsRef.current.keys())) {
        const pc = peerConnectionsRef.current.get(peerId);
        if (pc) {
          pc.onicecandidate = null;
          pc.ontrack = null;
          pc.onconnectionstatechange = null;
          pc.close();
        }
      }
      peerConnectionsRef.current.clear();
      pendingIceRef.current.clear();

      for (const audioEl of remoteAudioElsRef.current.values()) {
        audioEl.pause();
        audioEl.srcObject = null;
        audioEl.remove();
      }
      remoteAudioElsRef.current.clear();

      if (localStreamRef.current) {
        for (const track of localStreamRef.current.getTracks()) {
          track.stop();
        }
        localStreamRef.current = null;
      }

      voiceJoinedRef.current = false;
      setVoiceJoined(false);
      setVoiceMuted(false);
      setVoicePeers([]);
    },
    [sendVoiceSignal]
  );

  const attachRemoteAudio = useCallback((peerId: string, stream: MediaStream) => {
    if (typeof document === 'undefined') return;
    let audioEl = remoteAudioElsRef.current.get(peerId);
    if (!audioEl) {
      audioEl = document.createElement('audio');
      audioEl.autoplay = true;
      audioEl.setAttribute('playsinline', 'true');
      audioEl.dataset.voicePeer = peerId;
      audioEl.style.display = 'none';
      document.body?.appendChild(audioEl);
      remoteAudioElsRef.current.set(peerId, audioEl);
    }
    audioEl.srcObject = stream;
    void audioEl.play().catch(() => {
      // Autoplay may require user gesture in restricted browsers
    });
  }, []);

  const getOrCreatePeerConnection = useCallback(
    (peerId: string, forceRecreate = false): RTCPeerConnection | null => {
      if (typeof RTCPeerConnection === 'undefined') return null;
      if (forceRecreate && peerConnectionsRef.current.has(peerId)) {
        const oldPc = peerConnectionsRef.current.get(peerId);
        if (oldPc) {
          oldPc.onicecandidate = null;
          oldPc.ontrack = null;
          oldPc.onconnectionstatechange = null;
          oldPc.close();
        }
        peerConnectionsRef.current.delete(peerId);
      }
      const existing = peerConnectionsRef.current.get(peerId);
      if (existing) return existing;

      const pc = new RTCPeerConnection(VOICE_ICE_SERVERS);
      const localStream = localStreamRef.current;
      if (localStream) {
        for (const track of localStream.getTracks()) {
          pc.addTrack(track, localStream);
        }
      }
      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          sendVoiceSignal({
            signal_type: 'ice',
            to_client_id: peerId,
            payload: { candidate: ev.candidate.toJSON() },
          });
        }
      };
      pc.ontrack = (ev) => {
        const remoteStream = ev.streams[0] || new MediaStream([ev.track]);
        attachRemoteAudio(peerId, remoteStream);
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          cleanupPeerVoice(peerId, pc);
        }
      };
      peerConnectionsRef.current.set(peerId, pc);
      return pc;
    },
    [attachRemoteAudio, cleanupPeerVoice, sendVoiceSignal]
  );

  const flushPendingIce = useCallback(async (peerId: string, pc: RTCPeerConnection) => {
    const queued = pendingIceRef.current.get(peerId);
    if (!queued || queued.length === 0) return;
    pendingIceRef.current.delete(peerId);
    for (const candidate of queued) {
      await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
    }
  }, []);

  const initiateOfferToPeer = useCallback(
    async (peerId: string) => {
      const pc = getOrCreatePeerConnection(peerId, true);
      if (!pc) return;
      try {
        const offer = await pc.createOffer();
        if (peerConnectionsRef.current.get(peerId) !== pc) return;
        await pc.setLocalDescription(offer);
        if (peerConnectionsRef.current.get(peerId) !== pc) return;
        sendVoiceSignal({
          signal_type: 'offer',
          to_client_id: peerId,
          payload: { sdp: offer },
        });
      } catch {
        cleanupPeerVoice(peerId, pc);
      }
    },
    [cleanupPeerVoice, getOrCreatePeerConnection, sendVoiceSignal]
  );

  const handleWebRtcSignal = useCallback(
    async (msg: Record<string, unknown>) => {
      const fromId = String(msg.client_id || msg.from_client_id || '');
      if (!fromId || fromId === clientId) return;
      const targetId =
        typeof msg.to_client_id === 'string'
          ? msg.to_client_id
          : typeof msg.target_client_id === 'string'
          ? msg.target_client_id
          : null;
      if (targetId && targetId !== clientId) return;

      const payloadObj =
        msg.payload && typeof msg.payload === 'object'
          ? (msg.payload as Record<string, unknown>)
          : null;
      const signalType = String(msg.signal_type || msg.signal || '');
      if (signalType === 'voice_state') {
        const joined = Boolean(payloadObj?.joined ?? msg.joined);
        if (joined) {
          setVoicePeers((prev) => (prev.includes(fromId) ? prev : [...prev, fromId]));
          if (voiceJoinedRef.current) {
            if (!payloadObj?.reply) {
              sendVoiceSignal({
                signal_type: 'voice_state',
                to_client_id: fromId,
                payload: { joined: true, reply: true },
              });
            }
            if (!peerConnectionsRef.current.has(fromId) && clientId < fromId) {
              void initiateOfferToPeer(fromId);
            }
          }
        } else {
          cleanupPeerVoice(fromId);
        }
        return;
      }

      if (!voiceJoinedRef.current) return;

      if (signalType === 'offer') {
        const sdp = (payloadObj?.sdp ?? msg.sdp) as RTCSessionDescriptionInit | undefined;
        if (!sdp) return;
        setVoicePeers((prev) => (prev.includes(fromId) ? prev : [...prev, fromId]));
        const existingPc = peerConnectionsRef.current.get(fromId);
        const offerCollision = Boolean(existingPc && existingPc.signalingState !== 'stable');
        const isPolite = clientId < fromId;
        if (offerCollision && !isPolite) {
          return;
        }
        const pc = getOrCreatePeerConnection(fromId, offerCollision);
        if (!pc) return;
        try {
          await pc.setRemoteDescription(new RTCSessionDescription(sdp));
          if (peerConnectionsRef.current.get(fromId) !== pc) return;
          await flushPendingIce(fromId, pc);
          if (peerConnectionsRef.current.get(fromId) !== pc) return;
          const answer = await pc.createAnswer();
          if (peerConnectionsRef.current.get(fromId) !== pc) return;
          await pc.setLocalDescription(answer);
          if (peerConnectionsRef.current.get(fromId) !== pc) return;
          sendVoiceSignal({
            signal_type: 'answer',
            to_client_id: fromId,
            payload: { sdp: answer },
          });
        } catch {
          cleanupPeerVoice(fromId, pc);
        }
      } else if (signalType === 'answer') {
        const sdp = (payloadObj?.sdp ?? msg.sdp) as RTCSessionDescriptionInit | undefined;
        if (!sdp) return;
        setVoicePeers((prev) => (prev.includes(fromId) ? prev : [...prev, fromId]));
        const pc = peerConnectionsRef.current.get(fromId);
        if (!pc || pc.signalingState !== 'have-local-offer') return;
        try {
          await pc.setRemoteDescription(new RTCSessionDescription(sdp));
          if (peerConnectionsRef.current.get(fromId) !== pc) return;
          await flushPendingIce(fromId, pc);
        } catch {
          cleanupPeerVoice(fromId, pc);
        }
      } else if (signalType === 'ice') {
        const candidateInit = (payloadObj?.candidate ?? msg.candidate ?? msg.ice) as
          | RTCIceCandidateInit
          | undefined;
        if (!candidateInit) return;
        const pc = peerConnectionsRef.current.get(fromId);
        if (pc && pc.remoteDescription) {
          await pc.addIceCandidate(new RTCIceCandidate(candidateInit)).catch(() => {});
        } else {
          const list = pendingIceRef.current.get(fromId) || [];
          list.push(candidateInit);
          pendingIceRef.current.set(fromId, list);
        }
      }
    },
    [cleanupPeerVoice, clientId, flushPendingIce, getOrCreatePeerConnection, initiateOfferToPeer, sendVoiceSignal]
  );

  useEffect(() => {
    if (!panelOpen && voiceJoinedRef.current) {
      cleanupAllVoice(true);
    }
  }, [panelOpen, cleanupAllVoice]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (remoteApplyTimerRef.current !== null) {
        window.clearTimeout(remoteApplyTimerRef.current);
        remoteApplyTimerRef.current = null;
      }
      cleanupAllVoice(true);
    };
  }, [cleanupAllVoice]);

  useEffect(() => {
    roomClosedRef.current = false;
    setRoomCode(collabCodeFromUrl || null);
  }, [collabCodeFromUrl, project.project_id]);

  const refreshVersions = useCallback(async () => {
    if (!project.project_id) return;
    try {
      const res = await listProjectVersions(project.project_id, roomCode || collabCodeFromUrl);
      setVersions(res.items || []);
    } catch {
      // ignore if project not synced yet
    }
  }, [project.project_id, roomCode, collabCodeFromUrl]);

  // Load current collab session, bar comments & saved checkpoints on project switch
  useEffect(() => {
    let active = true;
    setCollabError(null);
    setChatMessages([]);
    if (disableCollabFetch) {
      setPeers([]);
      setTrackLocks({});
      setBarComments([]);
      setVersions([]);
      setRoomCode(null);
      return () => {
        active = false;
      };
    }
    void getCollabSession(project.project_id, collabCodeFromUrl)
      .then((res) => {
        if (!active) return;
        setPeers(res.members || []);
        setTrackLocks(res.track_locks || {});
        if (res.active && res.room_code) {
          setRoomCode(res.room_code);
        } else if (!collabCodeFromUrl && !res.active) {
          setRoomCode(null);
        }
      })
      .catch(() => {});

    void listStudioBarComments(project.project_id, collabCodeFromUrl)
      .then((res) => {
        if (active) setBarComments(res.items || []);
      })
      .catch(() => {
        if (active) setBarComments([]);
      });

    void listProjectVersions(project.project_id, collabCodeFromUrl)
      .then((res) => {
        if (active) setVersions(res.items || []);
      })
      .catch(() => {
        if (active) setVersions([]);
      });

    return () => {
      active = false;
    };
  }, [project.project_id, collabCodeFromUrl, disableCollabFetch]);

  const shouldConnectWs = !disableCollabFetch && !roomClosedRef.current && (panelOpen || Boolean(collabCodeFromUrl) || Boolean(roomCode));

  useEffect(() => {
    if (!shouldConnectWs || !project.project_id) {
      cleanupAllVoice(true);
      if (wsRef.current) {
        if (
          wsRef.current.readyState === WebSocket.OPEN ||
          wsRef.current.readyState === WebSocket.CONNECTING
        ) {
          wsRef.current.close();
        }
        wsRef.current = null;
      }
      setWsConnected(false);
      return;
    }

    let disposed = false;
    let keepAlive: number | null = null;

    const url = buildCollabWsUrl({
      projectId: project.project_id,
      clientId,
      roomCode: roomCode || collabCodeFromUrl,
      displayName,
    });

    const connectTimer = window.setTimeout(() => {
      if (disposed) return;

      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        if (disposed) {
          ws.close();
          return;
        }
        if (wsRef.current === ws) {
          setWsConnected(true);
          setCollabError(null);
        }
      };

      ws.onmessage = (evt) => {
        if (disposed) return;
        try {
          const msg = JSON.parse(String(evt.data || '{}')) as Record<string, unknown>;
          const type = String(msg.type || '');
          if (type === 'room_snapshot' || type === 'presence') {
            if (Array.isArray(msg.members)) {
              const nextMembers = msg.members as CollabPeerPresence[];
              setPeers(nextMembers);
              const activeIds = new Set(nextMembers.map((m) => m.client_id));
              for (const peerId of Array.from(peerConnectionsRef.current.keys())) {
                if (!activeIds.has(peerId)) {
                  cleanupPeerVoice(peerId);
                }
              }
              setVoicePeers((prev) => prev.filter((id) => activeIds.has(id)));
            }
            if (msg.track_locks && typeof msg.track_locks === 'object') {
              setTrackLocks(msg.track_locks as Record<string, CollabTrackLock>);
            }
            if (Array.isArray(msg.chat_history)) {
              setChatMessages(msg.chat_history as CollabChatMessage[]);
            }
          } else if (type === 'track_locks') {
            if (msg.track_locks && typeof msg.track_locks === 'object') {
              setTrackLocks(msg.track_locks as Record<string, CollabTrackLock>);
            }
          } else if (type === 'room_chat' && msg.message) {
            const incomingMsg = msg.message as CollabChatMessage;
            setChatMessages((prev) =>
              prev.some((m) => m.id === incomingMsg.id)
                ? prev
                : [...prev.slice(-49), incomingMsg]
            );
          } else if (type === 'state_sync') {
            if (msg.client_id !== clientId && msg.state) {
              runWithRemoteApply(() => {
                const incoming = msg.state as ProjectState;
                onRemoteStateRef.current(
                  incoming,
                  typeof msg.display_name === 'string' ? msg.display_name : undefined
                );
                setLastSyncNotice(
                  `Đã đồng bộ live từ ${typeof msg.display_name === 'string' ? msg.display_name : 'cộng tác viên'}`
                );
              });
            }
          } else if (type === 'midi_delta') {
            if (msg.client_id !== clientId && typeof msg.track_id === 'string') {
              const trackId = msg.track_id;
              const rawOp = String(msg.op ?? msg.action ?? 'upsert').toLowerCase();
              const op: MidiDeltaOp =
                rawOp === 'delete' || rawOp === 'remove'
                  ? 'delete'
                  : rawOp === 'replace'
                    ? 'replace'
                    : 'upsert';
              const baseProject = projectRef.current;
              const targetTrack = baseProject.tracks[trackId];
              if (targetTrack && targetTrack.type === 'midi') {
                const nextNotes = mergeMidiDeltaNotes(targetTrack.notes || [], {
                  op,
                  notes: Array.isArray(msg.notes) ? (msg.notes as Partial<MidiNote>[]) : undefined,
                  note:
                    msg.note && typeof msg.note === 'object'
                      ? (msg.note as Partial<MidiNote>)
                      : undefined,
                });
                const merged: ProjectState = {
                  ...baseProject,
                  tracks: {
                    ...baseProject.tracks,
                    [trackId]: {
                      ...targetTrack,
                      notes: nextNotes,
                    },
                  },
                };
                const fromName =
                  typeof msg.display_name === 'string' ? msg.display_name : undefined;
                runWithRemoteApply(() => {
                  projectRef.current = merged;
                  onRemoteStateRef.current(merged, fromName);
                  setLastSyncNotice(
                    `Đồng bộ MIDI (${trackId.toUpperCase()}) từ ${fromName || 'cộng tác viên'}`
                  );
                });
              }
            }
          } else if (type === 'webrtc_signal') {
            void handleWebRtcSignal(msg);
          } else if (type === 'bar_comment_event') {
            const action = String(msg.action || '');
            if (action === 'added' && msg.comment) {
              const c = msg.comment as StudioBarComment;
              setBarComments((prev) =>
                prev.some((x) => x.id === c.id)
                  ? prev
                  : [...prev, c].sort((a, b) => a.bar_number - b.bar_number)
              );
            } else if (action === 'updated' && msg.comment) {
              const c = msg.comment as StudioBarComment;
              setBarComments((prev) => prev.map((x) => (x.id === c.id ? c : x)));
            } else if (action === 'deleted' && typeof msg.comment_id === 'string') {
              setBarComments((prev) => prev.filter((x) => x.id !== msg.comment_id));
            }
          } else if (type === 'transport_cue') {
            const who = typeof msg.display_name === 'string' ? msg.display_name : 'Peer';
            const bar = typeof msg.bar === 'number' ? msg.bar : 1;
            setLastSyncNotice(`${who} cue phát tại Bar ${bar}`);
          } else if (type === 'room_closed') {
            roomClosedRef.current = true;
            cleanupAllVoice(false);
            setRoomCode(null);
            setWsConnected(false);
            setPeers([]);
            setTrackLocks({});
            setLastSyncNotice('Chủ phòng đã đóng phiên cộng tác.');
          } else if (type === 'error' && typeof msg.detail === 'string') {
            setCollabError(msg.detail);
          }
        } catch {
          // ignore malformed frames
        }
      };

      ws.onclose = (ev) => {
        if (wsRef.current === ws) {
          wsRef.current = null;
          setWsConnected(false);
          cleanupAllVoice(false);
          if (!disposed && !roomClosedRef.current && ev.code !== 1000 && ev.code !== 1008) {
            window.setTimeout(() => {
              if (!disposed && !roomClosedRef.current) {
                setReconnectSeq((n) => n + 1);
              }
            }, 2500);
          }
        }
      };

      keepAlive = window.setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping' }));
        }
      }, 25000);
    }, 30);

    return () => {
      disposed = true;
      window.clearTimeout(connectTimer);
      if (keepAlive !== null) {
        window.clearInterval(keepAlive);
      }
      if (syncTimerRef.current) {
        window.clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
      pendingSyncStateRef.current = null;
      cleanupAllVoice(true);
      const ws = wsRef.current;
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        ws.close();
      }
      if (wsRef.current === ws) {
        wsRef.current = null;
      }
      setWsConnected(false);
    };
  }, [
    shouldConnectWs,
    project.project_id,
    roomCode,
    collabCodeFromUrl,
    clientId,
    displayName,
    reconnectSeq,
    cleanupAllVoice,
    cleanupPeerVoice,
    handleWebRtcSignal,
    runWithRemoteApply,
  ]);

  // Send cursor / active tab telemetry
  useEffect(() => {
    const ws = wsRef.current;
    if (!wsConnected || !ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(
      JSON.stringify({
        type: 'cursor',
        bar: currentBar,
        track_id: activeTrack,
        active_tab: activeTab,
      })
    );
  }, [wsConnected, currentBar, activeTrack, activeTab]);

  const queueBroadcastState = useCallback((state: ProjectState) => {
    if (applyingRemoteRef.current) return;
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (syncTimerRef.current) {
      window.clearTimeout(syncTimerRef.current);
    }
    pendingSyncStateRef.current = state;
    syncTimerRef.current = window.setTimeout(() => {
      syncTimerRef.current = null;
      const toSend = pendingSyncStateRef.current;
      pendingSyncStateRef.current = null;
      const currentWs = wsRef.current;
      if (toSend && currentWs && currentWs.readyState === WebSocket.OPEN && !applyingRemoteRef.current) {
        currentWs.send(JSON.stringify({ type: 'state_sync', state: toSend }));
      }
    }, 260);
  }, []);

  const sendMidiDelta = useCallback(
    (trackId: string, op: MidiDeltaOp, notes: MidiNote[]) => {
      if (applyingRemoteRef.current) return;
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      if (syncTimerRef.current !== null) {
        window.clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
        const pending = pendingSyncStateRef.current;
        pendingSyncStateRef.current = null;
        if (pending) {
          ws.send(JSON.stringify({ type: 'state_sync', state: pending }));
        }
      }
      ws.send(
        JSON.stringify({
          type: 'midi_delta',
          track_id: trackId,
          op,
          notes,
        })
      );
    },
    []
  );

  const joinVoiceRoom = useCallback(async () => {
    setVoiceError(null);
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      setVoiceError('Cần kết nối WebSocket LIVE để vào Voice Room.');
      return;
    }
    if (voiceJoinedRef.current || inFlightVoiceJoinRef.current) return;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setVoiceError('Trình duyệt không hỗ trợ micro WebRTC (hoặc thiếu HTTPS).');
      return;
    }
    inFlightVoiceJoinRef.current = true;
    voiceJoinCancelledRef.current = false;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const activeWs = wsRef.current;
      if (
        voiceJoinCancelledRef.current ||
        !mountedRef.current ||
        roomClosedRef.current ||
        !activeWs ||
        activeWs.readyState !== WebSocket.OPEN
      ) {
        for (const track of stream.getTracks()) {
          track.stop();
        }
        return;
      }
      localStreamRef.current = stream;
      voiceJoinedRef.current = true;
      setVoiceJoined(true);
      setVoiceMuted(false);
      sendVoiceSignal({ signal_type: 'voice_state', payload: { joined: true } });

      const joinedVoicePeers = voicePeersRef.current.filter(
        (id) => id !== clientId && !peerConnectionsRef.current.has(id)
      );
      for (const peerId of joinedVoicePeers) {
        void initiateOfferToPeer(peerId);
      }
    } catch (err) {
      if (voiceJoinCancelledRef.current || !mountedRef.current || roomClosedRef.current) {
        return;
      }
      const message =
        err instanceof Error && err.message
          ? `Không thể truy cập micro: ${err.message}`
          : 'Không có quyền hoặc không tìm thấy thiết bị micro.';
      setVoiceError(message);
    } finally {
      inFlightVoiceJoinRef.current = false;
    }
  }, [clientId, initiateOfferToPeer, sendVoiceSignal]);

  const leaveVoiceRoom = useCallback(() => {
    setVoiceError(null);
    cleanupAllVoice(true);
  }, [cleanupAllVoice]);

  const toggleVoiceMute = useCallback(() => {
    const stream = localStreamRef.current;
    setVoiceMuted((prev) => {
      const next = !prev;
      if (stream) {
        for (const track of stream.getAudioTracks()) {
          track.enabled = !next;
        }
      }
      return next;
    });
  }, []);

  const broadcastCue = useCallback(() => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'transport_cue', playing: true, bar: currentBar }));
    }
  }, [currentBar]);

  const toggleTrackLock = useCallback((trackId: string, locked: boolean) => {
    setCollabError(null);
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'track_lock', track_id: trackId, locked }));
    } else {
      setCollabError('Cần kết nối WebSocket LIVE để khóa track.');
    }
  }, []);

  const sendRoomChat = useCallback((text: string) => {
    const clean = text.trim();
    if (!clean) return;
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'room_chat', text: clean }));
    } else {
      setCollabError('WebSocket chưa kết nối LIVE để gửi tin nhắn.');
    }
  }, []);

  const enableInvite = useCallback(async (projectIdOverride?: string) => {
    setCollabError(null);
    roomClosedRef.current = false;
    const targetPid = projectIdOverride || projectIdRef.current;
    try {
      const res = await enableCollabSession(targetPid);
      if (res.room_code) setRoomCode(res.room_code);
      setPeers(res.members || []);
      setTrackLocks(res.track_locks || {});
    } catch (err) {
      setCollabError(err instanceof ApiError ? err.detail : 'Không thể bật phòng cộng tác.');
    }
  }, []);

  const closeInvite = useCallback(async (projectIdOverride?: string) => {
    setCollabError(null);
    const targetPid = projectIdOverride || projectIdRef.current;
    try {
      await closeCollabSession(targetPid);
      roomClosedRef.current = true;
      cleanupAllVoice(false);
      setRoomCode(null);
      setWsConnected(false);
      setPeers([]);
      setTrackLocks({});
    } catch (err) {
      setCollabError(err instanceof ApiError ? err.detail : 'Không thể đóng phòng cộng tác.');
    }
  }, [cleanupAllVoice]);

  const addBarComment = useCallback(
    async (
      payload: { bar_number: number; track_id?: string; text: string },
      projectIdOverride?: string
    ) => {
      setCollabError(null);
      const targetPid = projectIdOverride || projectIdRef.current;
      try {
        const created = await addStudioBarComment(
          targetPid,
          { ...payload, author_name: displayName },
          roomCode || collabCodeFromUrl
        );
        setBarComments((prev) =>
          prev.some((x) => x.id === created.id)
            ? prev
            : [...prev, created].sort((a, b) => a.bar_number - b.bar_number)
        );
      } catch (err) {
        setCollabError(err instanceof ApiError ? err.detail : 'Không thể thêm ghi chú.');
      }
    },
    [displayName, roomCode, collabCodeFromUrl]
  );

  const toggleResolved = useCallback(
    async (commentId: string, nextResolved: boolean, projectIdOverride?: string) => {
      setCollabError(null);
      const targetPid = projectIdOverride || projectIdRef.current;
      try {
        const updated = await toggleStudioBarCommentResolved(
          targetPid,
          commentId,
          nextResolved,
          roomCode || collabCodeFromUrl
        );
        setBarComments((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
      } catch (err) {
        setCollabError(err instanceof ApiError ? err.detail : 'Không thể cập nhật trạng thái ghi chú.');
      }
    },
    [roomCode, collabCodeFromUrl]
  );

  const deleteComment = useCallback(
    async (commentId: string, projectIdOverride?: string) => {
      setCollabError(null);
      const targetPid = projectIdOverride || projectIdRef.current;
      try {
        await deleteStudioBarComment(targetPid, commentId, roomCode || collabCodeFromUrl);
        setBarComments((prev) => prev.filter((x) => x.id !== commentId));
      } catch (err) {
        setCollabError(err instanceof ApiError ? err.detail : 'Không có quyền xóa ghi chú này.');
      }
    },
    [roomCode, collabCodeFromUrl]
  );

  const saveCheckpoint = useCallback(
    async (label?: string, stateOverride?: ProjectState, projectIdOverride?: string) => {
      setVersionsBusy(true);
      setCollabError(null);
      const effectiveState = stateOverride || projectRef.current;
      const targetPid = projectIdOverride || effectiveState.project_id || projectIdRef.current;
      try {
        const created = await createProjectVersion(
          targetPid,
          { label, state: effectiveState },
          roomCode || collabCodeFromUrl
        );
        setVersions((prev) => [created, ...prev]);
        setLastSyncNotice(`Đã lưu Checkpoint "${created.label}"`);
        return created;
      } catch (err) {
        setCollabError(err instanceof ApiError ? err.detail : 'Không thể lưu Checkpoint.');
        return null;
      } finally {
        setVersionsBusy(false);
      }
    },
    [roomCode, collabCodeFromUrl]
  );

  const restoreCheckpoint = useCallback(
    async (versionId: string) => {
      setVersionsBusy(true);
      setCollabError(null);
      try {
        const res = await restoreProjectVersion(
          project.project_id,
          versionId,
          roomCode || collabCodeFromUrl
        );
        if (res.project_state) {
          runWithRemoteApply(() => {
            onRemoteStateRef.current(res.project_state, 'Checkpoint');
            setLastSyncNotice(`Đã khôi phục Checkpoint "${res.label}"`);
          });
        }
        return res.project_state;
      } catch (err) {
        setCollabError(err instanceof ApiError ? err.detail : 'Không thể khôi phục Checkpoint.');
        return null;
      } finally {
        setVersionsBusy(false);
      }
    },
    [project.project_id, roomCode, collabCodeFromUrl, runWithRemoteApply]
  );

  const removeCheckpoint = useCallback(
    async (versionId: string) => {
      setVersionsBusy(true);
      setCollabError(null);
      try {
        await deleteProjectVersion(project.project_id, versionId);
        setVersions((prev) => prev.filter((v) => v.id !== versionId));
      } catch (err) {
        setCollabError(err instanceof ApiError ? err.detail : 'Chỉ chủ sở hữu mới có quyền xóa Checkpoint.');
      } finally {
        setVersionsBusy(false);
      }
    },
    [project.project_id]
  );

  return {
    clientId,
    wsConnected,
    roomCode: roomCode || collabCodeFromUrl,
    peers,
    trackLocks,
    chatMessages,
    barComments,
    versions,
    versionsBusy,
    lastSyncNotice,
    collabError,
    voiceJoined,
    voiceMuted,
    voicePeers,
    voiceError,
    isApplyingRemoteRef: applyingRemoteRef,
    queueBroadcastState,
    sendMidiDelta,
    joinVoiceRoom,
    leaveVoiceRoom,
    toggleVoiceMute,
    broadcastCue,
    toggleTrackLock,
    sendRoomChat,
    enableInvite,
    closeInvite,
    addBarComment,
    toggleResolved,
    deleteComment,
    refreshVersions,
    saveCheckpoint,
    restoreCheckpoint,
    removeCheckpoint,
  };
}
