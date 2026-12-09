# Tài liệu Thiết kế Kiến trúc & Giao diện Hệ thống (`DESIGN_SPEC`)
## Dự án: AI Music Studio (Hybrid Multi-Agent DAW)

- **Phiên bản:** 3.0 (Phase 1–11D Complete: Hybrid Cloud Pro DAW, SOLID, Copilot v2 30-Tool, Beat 60-Bar, GlobalMiniPlayer, R1–R3 Gemini Vocal Booth, 20-Agent Hardening, Phase 11A MIDI Humanizer, Phase 11B Pro FX Rack, Phase 11C `midi_delta` & WebRTC Voice Room, Phase 11D Account Security/Export/Presigned S3/OAuth2/Telemetry)
- **Cập nhật lần cuối:** 2026-12-07
- **Liên kết tài liệu:** [REQUIREMENTS.md](./REQUIREMENTS.md) | [SRS.md](./SRS.md) | [API_AND_UI_SPEC.md](./API_AND_UI_SPEC.md) | [MULTI_AGENT_ARCHITECTURE.md](./MULTI_AGENT_ARCHITECTURE.md) | [PHASES_OVERVIEW.md](./PHASES_OVERVIEW.md)

---

## 1. Kiến trúc Hệ thống Tổng thể (Option B — Hybrid Cloud SaaS)

```mermaid
flowchart LR
    subgraph Edge["TLS & Proxy (:8443 Caddy HTTPS)"]
        CAD["Caddy Reverse Proxy (local internal TLS + SSE flush)"]
    end

    subgraph Browser["Browser Client (:3000 React 19 + Vite / :3001 Nginx --profile full)"]
        UI["Pages: Home / Create / Studio / Library / Share / Creators / Settings / Login"]
        WA["Web Audio Pro FX + WebMIDI + WebRTC Voice (player.ts + webmidi.ts + useStudioCollab.ts)"]
        IDB[("IndexedDB Draft, Audio Blob & Chat Threads")]
    end

    subgraph Core["Core Backend (:8000 Java 21 Spring Boot 3.4)"]
        SEC["SecurityHeadersFilter + AuthInterceptor (Hybrid JWT/OAuth2) + QuotaRateLimitService"]
        CTRL["REST, SSE & WS /ws/collab (state_sync, midi_delta, webrtc_signal, track_lock, room_chat)"]
        ORCH["AgentOrchestrator (120s timeout, QA <= 2, JobBudget, 15m Eviction)"]
        LLM["LlmAdapter (Gemini 3.8 Flash + Interactions/TTS + OpenAI + Mock)"]
        FB["JavaAudioFallbackService (WAV/MIDI/EQ/ProFX/Limiter/Stems/FLAC/ID3)"]
    end

    subgraph Cloud["Cloud & State Tier"]
        RED[("Redis 7-alpine (:16379, Undo x50)")]
        PG[("PostgreSQL 16 (:15432) / H2 Local Fallback")]
        S3[("MinIO S3 (:19000 SigV4 + Presigned URLs) / Local S3 Fallback")]
    end

    subgraph Worker["Audio DSP Service (:8001 Docker Python FastAPI)"]
        DSP["Denoise / Pitch Analyzer / Cepstral Auto-Tune / Stem Separation"]
        REN["FluidSynth (FluidR3_GM.sf2 / Custom .sf2) + Pro FX & Master Bus Renderer + FLAC/MP3/WAV"]
    end

    subgraph External["External Cloud LLM APIs"]
        GEM["Google Gemini API"]
        OAI["OpenAI API"]
    end

    CAD --> UI
    CAD --> SEC
    UI <-->|"REST + SSE + Bearer JWT (/api proxy)"| SEC --> CTRL
    UI <--> IDB
    UI --> WA
    CTRL --> ORCH
    ORCH --> LLM
    LLM -.-> GEM
    LLM -.-> OAI
    CTRL <--> RED
    CTRL <--> PG
    CTRL <--> S3
    CTRL -->|"HTTP/1.1 Internal DSP"| DSP
    CTRL -->|"Render / Export"| REN
    CTRL -.->|"Worker offline fallback"| FB
```

---

## 2. Thiết kế Luồng Dữ liệu & Phục hồi (`Sequence Diagrams`)

### 2.1. Luồng Phối khí, Auto-Rehydrate TTL & Studio Loop

```mermaid
sequenceDiagram
    participant U as User / Browser
    participant IDB as IndexedDB
    participant BE as Spring Boot (:8000)
    participant RED as Redis (:16379)
    participant WRK as Audio Worker (:8001)

    U->>BE: POST /api/audio/upload (WAV <= 50MB)
    BE->>RED: Save ProjectState (24h TTL) & Audio (12h TTL)
    U->>IDB: Save local draft & raw Blob (every 7s / edits)
    U->>BE: POST /api/jobs/generate + GET /events (SSE 120s)
    BE->>WRK: /internal/audio/analyze & autotune
    WRK-->>BE: BPM, Key, raw_melody_midi, tuned WAV
    BE-->>U: SSE (agent_step, qa_retry, completed + ProjectState)

    Note over U,RED: Neu mo lai Studio sau khi Redis Audio TTL het han:
    U->>BE: GET /api/audio/asset (404 / missing buffer)
    U->>IDB: Load raw & overdub Blobs
    U->>BE: Re-upload -> Denoise -> Autotune -> PUT /sync
    BE->>RED: Khoi phuc lai hot cache trong Redis
```

---

## 3. Thiết kế Mô hình Dữ liệu (`Shared Project State`)

```mermaid
erDiagram
    PROJECT_STATE ||--|| PROJECT_CONFIG : contains
    PROJECT_STATE ||--|| AUDIO_ASSETS : references
    PROJECT_STATE ||--|| PROJECT_ANALYSIS : has
    PROJECT_STATE ||--|| AUTOTUNE_SETTINGS : configures
    PROJECT_STATE ||--|| SONG_STRUCTURE : defines
    PROJECT_STATE ||--|| PROJECT_LYRICS : contains
    PROJECT_STATE ||--|| MASTERING_SETTINGS : applies
    PROJECT_STATE ||--o{ TRACK_STATE : owns

    SONG_STRUCTURE ||--o{ SONG_SECTION : splits
    SONG_STRUCTURE ||--o{ CHORD_EVENT : schedules
    PROJECT_LYRICS ||--o{ LYRIC_LINE : lines
    TRACK_STATE ||--o{ AUDIO_CLIP : audio_clips
    TRACK_STATE ||--o{ MIDI_NOTE : midi_notes
```

*Quy ước chính của Schema:*
- **`TrackState`** hỗ trợ cả `"audio"` (`clips[]`) và `"midi"` (`instrument`, `notes[]`), cùng dùng chung bộ Mixer + DSP (`volume`, `pan`, `low_db`, `mid_db`, `high_db`, `reverb_send`, `delay_send`, `mute`, `solo`, `locked`), **Phase 11B Pro FX Rack** (`comp_threshold_db`, `comp_ratio`, `stereo_width`, `sidechain_duck`, `saturation`) và trường tùy chọn **`automation`** (`volume`, `pan`, `filter`, `reverb` breakpoints).
- **`MasteringSettings`** lưu `auto_mix_enabled`, `limiter_ceiling_db` (`<= -1.0 dBFS`), `target_lufs` (`-9 | -14 | -16`), cùng **Phase 11B Master Bus FX** (`master_comp_amount`, `master_stereo_width`, `master_warmth`).
- **`SongSection`** (`name`, `start_bar`, `bars`, `energy`, `has_user_motif`) điều khiển cả bố cục phối khí của `ArrangerAgent` (`short` / `standard` / `extended` 60 bars, tối đa `<= 256` bars), phân khúc khung Pattern MIDI, lẫn làn **Dynamics Automation Envelope** kéo chỉnh trực tiếp trên Playlist.

---

## 4. Thiết kế Giao diện & Hệ thống Component Frontend

### 4.1. Code-Splitting & Cấu trúc Module React
- **`App.tsx`, `AuthProvider.tsx`, `PlaybackProvider.tsx` & `ErrorBoundary.tsx`:** Nạp lười (`React.lazy` + `Suspense`) toàn bộ các route (`HomePage`, `CreatePage`, `StudioPage`, `LibraryPage`, `SharePage`, `CreatorProfilePage`, `SettingsPage`, `LoginPage`, `NotFoundPage`), quản lý **Hybrid Guest + JWT Session** (`AuthModal.tsx`, `http.ts`), `Authorization: Bearer` headers, phát nhạc nền xuyên trang qua **`GlobalMiniPlayer.tsx`** và hiển thị **Quota Workspace** trên `AppShell.tsx` (kèm Mobile Nav `< 640px`).
- **`ProjectProvider.tsx`:** Quản lý trạng thái dự án thống nhất (gồm `fxHelpers.ts` cho Phase 11B/11C & `projectOwnership.ts` auto-clone R3), bộ bảo vệ bất đồng bộ **`saveSeqRef`** (chống stale save ghi đè), và đồng bộ 2 tầng `IndexedDB` + `/api/projects/{id}/sync` (sao lưu bền vững vào `CloudDatabaseService`).
- **`StudioPage.tsx`, `SharePage.tsx` & các Module con (SOLID):**
  - `QuickStudioView.tsx`: Chế độ nghe thử gọn, đổi Genre/Mood/BPM, **A/B Nghe thử hợp âm** (`auditionChordProgression`) và Regenerate 1 chạm; hỗ trợ **50 bước Undo** (`slice(-49)`), bảng phím tắt `StudioShortcutsModal.tsx` (`?`).
  - `TimelineEditor.tsx` + `WaveformClipCanvas.tsx`: Playlist đa làn chuẩn **FL Studio 12 Clip Frame** (`<= 256` bars), kèm bộ chuyển tham số Automation **`DYN | VOL | PAN | FILT | REVERB`** (phát realtime qua Web Audio `linearRampToValueAtTime`) và nút tách **Stem Vocal/Beat**.
  - `VocalSongwritingPanel.tsx`: **R1 Vocal-over-Beat Booth** (`countInBars`, `overdubAnchorMode`, bù trễ mic, Bản Đồ Khoảng Vào Beat) & **R2 Gemini Vocal Synthesis** (`POST /api/studio/synthesize-vocal`).
  - `StepSequencer.tsx`: Lưới trống hỗ trợ `4/4` (16 bước) và `3/4` / `6/8` (12 bước), kèm nút **Phase 11A `+ Fill` & `Swing`** (`POST /api/studio/midi-transform`).
  - `PianoRollEditor.tsx` + `webmidi.ts`: Bộ soạn nốt C1–C7, Scale highlight, Quantize, Velocity lane, Copy/Paste nốt, nút **Phase 11A `Humanize` / `Voicing` / `Arp`** (`midiTransforms.ts`) và kết nối bàn phím **Hardware WebMIDI** (`useWebMidi`).
  - `PitchCurveEditor.tsx`: Bộ chỉnh cao độ trực quan (**Visual Pitch Curve Editor** — semitone nudge & scale snap) gắn trong tab **`Auto-Tune DSP`**.
  - `ConsoleMixerPanel.tsx` (`mixer/{MixerChannelStrip,MixerFxBusPanel,MixerMasterStrip,meterUtils}`): Kênh trộn dọc 3-Band EQ, FX Send trên mọi kênh (`BUS A Reverb` + `BUS B Delay`), **Phase 11B Pro FX Rack (`CMP`, `DRV`, `WID`, `DCK`)**, LED Meter và Master Bus (**Target LUFS `-9 | -14 | -16`**, **Warmth / Glue / Width**, Peak Limiter `<= -1.0 dBFS`).
  - `StudioCollabPanel.tsx` (`collab/{CollabNotesTab,CollabLockChatTab,CollabVersionsTab}` + `useStudioCollab.ts`) & `StudioPublishModal.tsx`: Xuất **FLAC Lossless** / **MP3 ID3**, modal xuất bản Master công khai lên S3/MinIO kèm **Target LUFS (`-9 | -14 | -16`)**, nút **`Versions`** / **`Collab`** kết nối `/ws/collab` đồng bộ presence, **`state_sync`**, **Phase 11C sub-note `midi_delta`**, **Phase 11C `webrtc_signal` Voice Room (WebRTC P2P)**, `track_lock`, `room_chat`, **Pinned Bar Notes** & **Named Version Checkpoints**.
  - `SharePage.tsx` & `CreatorProfilePage.tsx`: Trình phát Showcase công khai (`/share` & `/share/:slug`) tích hợp nút Phát ngay vào `GlobalMiniPlayer`, bộ lọc **Feed Đang theo dõi / Khám phá**, **Trending Sort**, **Top Producers Spotlight**, trang hồ sơ **`/creators/:creatorId`**, nút **Thích**, thanh tiến độ gắn **Timeline Comment Markers**, bình luận mốc thời gian, badge nguồn gốc **`Remix từ ...`** (`remixed_from`) và nút **Remix trong Studio**.
  - `SettingsPage.tsx` & `LoginPage.tsx`: Cấu hình Dual LLM, Test API Key, upload **Custom `.sf2` SoundFont** (`<= 50 MB`, song song mặc định `FluidR3_GM.sf2`), **Phase 11D Đổi mật khẩu (`POST /api/auth/change-password`) & Xuất dữ liệu JSON (`GET /api/auth/export-data`)**, hiển thị **OAuth2 Readiness (`OAuth Env Configured (Local Sandbox Fallback)` / `Local Sandbox Mode`)**, và theo dõi sức khỏe **PostgreSQL/H2** + **MinIO S3 (Presigned URLs)** + **`cloud.phase: "11A-11D"`**.
  - `AiCoachChatDrawer.tsx` (`coach/{CoachMarkdown,CoachMessageBubble,CoachComposerBar}`): Ngăn kéo **AI Music Copilot v2** toàn cục trên ứng dụng (`AppShell.tsx` + `ProjectProvider.tsx`), hỗ trợ Multi-Turn Conversation, Slash `/` 12 lệnh, SSE Stream, Mic WAV / Speech & đính kèm Audio (`<= 20 MB`), **A/B Nghe thử hợp âm**, **Áp dụng tất cả**, **Hoàn tác 1 chạm (`Revert`)** và lưu hội thoại trong `IndexedDB` (`chat_threads`).

### 4.2. Quy chuẩn Thẩm mỹ DAW & Khung Clip FL Studio 12
- **Bảng màu nền Hardware Dark:**
  - Studio Shell `#111317`, Sidebar `#16191f`, Panel `#1b1e25`, Lane nền phân cụm 4 ô nhịp `#1c2331` / `#131822`, đường chia Beat `rgba(255,255,255,0.045)`, Playhead xanh lá `#4ade80`.
- **Cấu trúc 3 loại Khung Clip trên Playlist (`17px Header + Thân bán trong suốt thấy lưới nhịp`):**
  1. **Audio Waveform (`Vocal`, `Overdub`, `Texture`):** Header màu đặc (`#3c9678` / `#aa4562` / `#4f679e`) + biểu tượng sóng `∿`; thân vẽ **đa giác sóng đối xứng liên tục** (`WaveformClipCanvas`) tối đa `480` mẫu kèm Fade-In/Out chéo và progress xanh khi phát.
  2. **Automation Envelope (`DYN | VOL | PAN | FILT | REVERB`):** Header xanh thép (`#4a6592`) + icon spline `⟋`; thân vẽ đường cong SVG gradient thể hiện `section.energy` (`DYN`) hoặc `TrackState.automation` (`volume`, `pan`, `filter` lowpass `380–20000 Hz`, `reverb`) cùng chấm neo kéo trực tiếp (lưu qua Undo/Redo).
  3. **MIDI Pattern (`Drums`, `Bass`, `Harmony`, `Lead`):** Tự động cắt khung theo từng `SongSection` hoặc cụm 4 ô nhịp (tự gắn biến thể `#2`, `#3` khi họa tiết nốt đổi); header đặc (`#9d6f2c` / `#6e56a4` / `#4c76a8` / `#388680`) + icon Pattern + Piano Roll thu gọn bên trong.

---

## 5. Thiết kế AI Copilot Toàn Diện & An Toàn Hệ Thống

### 5.1. Kiến trúc Global AI Music Copilot v2 (`4 Modes + Mini-RAG + Multimodal + 30 Tool Calling`)
- **4 chế độ chuyên biệt (`CoachAssistantMode`) gắn vào `AppShell` toàn app (`/`, `/create`, `/library`, `/share`, `/creators`, `/settings`, `/studio/:id`):**
  1. `producer`: Điều hướng trang, khởi tạo Starter Template từ Home, đánh giá cấu trúc, BPM, đặt mô-típ Chorus, Overdub & Fit Check, tách Stem Vocal/Beat, Checkpoints & Publish.
  2. `arrangement`: Gợi ý & **A/B Nghe thử tiến trình hợp âm** (`vi - IV - I - V`, ...), đổi nhịp `4/4|3/4|6/8`, thêm đoạn (`Bridge`), kéo **Dynamics Energy%**, tái tạo track trống/bass/đệm, và **Phase 11A `humanize_track` / `transform_midi`** (Swing, Drop-2/Open Voicing, Arpeggiator, Drum Fills).
  3. `lyricist`: Viết hoặc sửa từng dòng lời Việt/Anh/Song ngữ khớp mật độ nốt/âm tiết (`update_lyrics_lines`, `suggest_lyrics`).
  4. `mix`: Tư vấn & chỉnh trực tiếp **3-Band EQ (`low_db`, `mid_db`, `high_db`)**, `volume`, `pan`, **FX Sends (`reverb_send`, `delay_send`)**, **Automation Curve (`set_automation`)**, **Phase 11B Pro FX Rack (`set_fx_rack`: Comp, Width, Duck, Drive + Master Warmth/Width/Glue)**, Target LUFS (`-9 | -14 | -16`), Auto-Tune preset, Auto-Trim & Auto-Mix `-1.0 dBFS`.
- **Mini-RAG & Native Tool Calling (`30 Tools`):**
  - `DawPlaybook.java` chuẩn hóa tiếng Việt không dấu (NFD) để truy hồi 10 chủ đề playbook (`route`, `query`, `mode`) và truyền cùng `CoachAudioInspector` telemetry + `CoachMusicAdvisor` + full snapshot (`tracks`, `automation`, EQ, FX Rack, lyrics, sections, `fit_check`) vào LLM.
  - `LlmAdapter.generateConversationWithTools` / `generateAudioWithTools` gọi native Gemini `functionDeclarations` (kèm `inlineData` audio) hoặc OpenAI `tools` (tự chuyển JSON Schema `type` về lowercase) với **30 Native Tool Actions** và **Holistic Project Audit** khi người dùng hỏi *"AI làm được gì / đề xuất mọi thứ"*.
- **Cơ chế An toàn (`Human-in-the-loop` + 1-Click Revert & IndexedDB Thread Memory):**
  - AI chỉ đề xuất mảng `suggested_actions[]` (`set_track_mix`, `manage_track`, `apply_drum_groove`, `humanize_track`, `transform_midi`, `edit_structure_and_dynamics`, `update_lyrics_lines`, `suggest_lyrics`, `rearrange_chords`, `apply_autotune`, `auto_mix`, `auto_trim_vocal`, `set_mastering`, `regenerate_track`, `regenerate_song`, `update_config`, `transport_control`, `navigate_tab`, `navigate_route`, `switch_studio_mode`, `create_template`, `export_project`, `save_checkpoint`, `open_publish_modal`, `open_collab_drawer`, `test_health`, `clear_cache`, `separate_stems`, `set_automation`, `set_fx_rack`).
  - Không tự ý sửa `ProjectState`; người dùng bấm từng nút hoặc **Áp dụng tất cả**, đồng thời snapshot trước khi chạy được giữ lại cho nút **`Hoàn tác` (1-Click Revert)**. Lịch sử chat lưu bền vững trong store `chat_threads` (`IndexedDB v2`).
- **Model & Fallback Resilience (`LlmAdapter.java` & `GeminiProviderClient.java`):**
  - Mặc định gọi **`gemini-3.8-flash`** (hỗ trợ `/v1beta/interactions` với `45s` transient cooldown fallback `gemini-3.8-flash` -> `gemini-3.5-flash-lite` + TTS `gemini-3.8-flash-tts`/`gemini-3.8-flash-lite-tts`/`lyria-3.5`, và `x-goog-api-key` cho cả `AQ...` lẫn `AIza...`); nếu chưa cấu hình API Key hoặc quá tải cloud sẽ tự rơi mượt về `CoachMusicAdvisor` + `CoachAudioInspector` cục bộ.
- **Kiểm chứng Tự động Toàn Stack:** **69 `@Test` trên 12 class backend**, **28 pytest trên `audio-worker`**, và **10 frontend tests** (`node --test tests/*.test.mjs`).

### 5.2. Kiến trúc Phòng thủ Bảo mật (Local Hardening Layers)
- **Transport & Headers:** Cổng Docker `audio-worker`, `backend`, `redis`, `postgres`, `minio`, `caddy`, `frontend` bind về `127.0.0.1`; mọi HTTP response gắn `SecurityHeadersFilter` (`nosniff`, `DENY`, `no-referrer`, `Permissions-Policy`); `CorsConfig` giới hạn local origins.
- **Upload & DoS Bounds:** Kiểm tra `file.getSize()` trước khi đọc vào RAM (`<= 55 MB` Servlet, `<= 50 MB` audio/soundfont, `<= 20 MB` `/api/coach/chat/audio`, `_read_upload_bounded` `413` trên Python worker); kiểm soát Zip Bomb (`<= 64 entries`, `<= 60 MB/entry`, `<= 120 MB` tổng); chặn `total_bars > 256` (`HTTP 400`) trước khi cấp phát mảng render và timeout **`120s`** mỗi bước Multi-Agent kèm `JobBudget`.
- **Bảo vệ Dữ liệu & Key:** Che toàn bộ key dạng `AIza...` / `sk-...` / `AQ...` / `key=...` trong thông báo lỗi HTTP ở `LlmAdapter`; import `.aimusic` (backend endpoint mặc định `overwrite=true`, FE client truyền `overwrite=false` tránh đè mất bài trùng ID).
