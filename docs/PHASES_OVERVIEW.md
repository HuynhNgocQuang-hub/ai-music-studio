# Tổng quan Toàn bộ Các Phase Phát triển (Phase 1 – Phase 11D)
## Dự án: AI Music Studio (Hybrid Multi-Agent DAW)

- **Phiên bản tài liệu:** 2.0 (Phase 1–11D Complete: Hybrid Cloud Pro DAW, SOLID, Copilot v2 30-Tool, Beat 60-Bar, GlobalMiniPlayer, R1–R3 Gemini Vocal Booth, 20-Agent Hardening, Phase 11A MIDI Humanizer, Phase 11B Pro FX Rack, Phase 11C `midi_delta` & WebRTC Voice Room, Phase 11D Account Security/Export/Presigned S3/OAuth2/Telemetry)
- **Cập nhật lần cuối:** 2026-12-07
- **Liên kết liên quan:** [README.md](../README.md) | [REQUIREMENTS.md](./REQUIREMENTS.md) | [DESIGN_SPEC.md](./DESIGN_SPEC.md) | [SRS.md](./SRS.md) | [API_AND_UI_SPEC.md](./API_AND_UI_SPEC.md) | [MULTI_AGENT_ARCHITECTURE.md](./MULTI_AGENT_ARCHITECTURE.md) | [TASK_BOARD.md](./TASK_BOARD.md)

---

## 1. Tóm tắt Tiến độ Toàn bộ Các Phase

| Phase | Tên Phase | Trạng thái | Mục tiêu & Điểm nhấn Chính | Bằng chứng Kiểm chứng |
| :--- | :--- | :--- | :--- | :--- |
| **Phase 1** | **MVP Core Pipeline (Option B)** | `DONE` | Thu/Upload giọng $\rightarrow$ Denoise $\rightarrow$ Analyze (BPM/Key/Pitch) $\rightarrow$ Auto-Tune Presets $\rightarrow$ Multi-Agent `Preserve + Accompaniment` $\rightarrow$ Quick Preview & Export | `mvn test` `19/19`, `worker` `8/8`, `test_phase1_e2e.py` `10/10` |
| **Phase 2** | **Full Song, Hybrid Clips, Overdub & Lyric/Coach** | `DONE` | *Enhance Melody*, *Full Song* (`short`/`standard` có `Bridge`), cắt ghép Clip, thu đè Overdub + AI Fit Check, Stems `.zip`, `Lyricist` & `AI Coach` | `mvn test` `24/24`, `PHASE2_3_REPORT.md` Live `:8000` `8/8` |
| **Phase 3** | **Pro DAW-lite & Auto-Tune Chuyên sâu** | `DONE` | **Piano Roll** C1–C7 + Quantize, **Chord Timeline** + `rearrange`, **Auto-Tune Pro** (`retune_speed_ms`, `humanize`, `mix_percent`, `Auto-Follow`), Auto-Mix & Export `.mid` | Kết hợp verified cùng Phase 2 + `AUDIT-BUG-01..03` fix (`31/31` mvn) |
| **Phase 4** | **Pro DAW Redesign, Persisted EQ + Send FX & Full CRUD** | `DONE` | Giao diện **Hardware Dark Pro DAW**, tách route audio Web Audio từng kênh, **3-Band EQ + Send FX Bus**, CRUD đầy đủ 5 trang, gom Docker Compose `music`, Test API Key | `mvn package` `33/33`, `worker` `14/14`, Live E2E `18/18` |
| **Phase 5** | **Optimization, FL Clip Frames, 4-Mode Chatbot & Security** | `DONE` | Route lazy-loading + TTL **Auto-Rehydrate**, khung Clip **FL Studio 12**, Chatbot **4 chế độ** (`gemini-3.8-flash`), Security & DoS Hardening (Zip Bomb, `413`, `total_bars <= 256`) | `mvn -B package` `35/35`, `worker` `16/16`, Live E2E `20/20` |
| **Phase 6A** | **Global 22-Tool AI Copilot, SSE & Multimodal** | `DONE` | Copilot gắn trên **cả 5 trang**, **Mini-RAG `DawPlaybook`**, **22 Native Tool Actions**, Holistic Audit (*"đề xuất mọi thứ"*), SSE Stream, Audio/Mic Input `<= 10 MB`, `chat_threads` IndexedDB | `mvn -B package` `37/37`, `worker` `16/16`, Live E2E `21/21`, Chrome `recording_8..11.mp4` |
| **Phase 6B** | **Stem Separation, Multi-Param Automation & A/B Audition** | `DONE` | Tách Stem **Vocal + Beat**, Automation đa tham số **`DYN \| VOL \| PAN \| FILT \| REVERB`** via `AudioParam.linearRampToValueAtTime`, **Nghe thử hợp âm** A/B, nâng lên **24 Tools** | `mvn -B package` `38/38`, `worker` `17/17`, `vite build` `2167` modules, Live E2E `21/21`, Chrome `recording_12.mp4` |
| **Phase 7** | **Visual Pitch Curve, WebMIDI, Custom `.sf2` & Undo 50** | `DONE` | **Visual Pitch Curve Editor** (semitone nudge/scale snap), **Hardware WebMIDI** keyboard, nạp **Custom `.sf2` SoundFont** (`<= 50 MB`), mở rộng **Undo 50 bước** | Verified chung đợt Phase 6B + Phase 7 (`38/38` BE, `17/17` worker, `21/21` E2E, `recording_12.mp4`) |
| **Phase 8** | **Multi-User Cloud Workspace & Publishing (Hybrid SaaS)** | `DONE` | **Hybrid Guest + JWT Auth & Logout JTI Revocation**, **S3 Audio Auto-Rehydration & Full Controller `403` Ownership**, **Workspace Scope (`all\|mine\|public`)**, **PostgreSQL + H2 Fallback**, **MinIO S3 + Local Fallback**, **Daily Quota Progress & Rate-Limit (`429`)**, **Caddy HTTPS**, **Master FLAC/ID3**, **Public Showcase Filters `/share/:slug`** & **Multi-User Remix** | `mvn -B package` **`41/41`**, `vite build` **`2171` modules**, `docker compose config -q` `0`, Live HTTP Proxy **16/16 PASS** (`10` auth + `6` Phase 8), Chrome Live E2E (`100/100` Accessibility trên `/login`, `/library`, `/share`, `/settings`, `0` console/HTTP errors) |
| **Phase 9** | **Realtime Studio Collaboration & Community Showcase** | `DONE` | **WebSocket `/ws/collab`** (`2 MB` buffer, Vite `/ws`, Caddy `/ws/*`) với JWT + invite `room_code`, live presence/cursor, anti-echo `state_sync` & `transport_cue`; **Studio Pinned Bar Notes** (`studio_bar_comments`); **Showcase `/share/:slug` Likes (`release_likes`) & Timestamp Comments (`release_comments`)** kèm timeline markers tương tác | `mvn -B package` **`43/43`** (`CollabPhase9Tests` >16KB WS test PASS), `vite build` **`2173` modules**, Live WS+HTTP Proxy `live_phase9_test.mjs` **8/8 PASS**, Chrome Live E2E (`4d7a9921`): 2-tab `LIVE` sync + Showcase Likes/Comments **PASS**, Lighthouse Accessibility **100/100** (`/studio` & `/share/:slug`), `0` errors/warnings |
| **Phase 10B** | **Creator Profiles, Follow Feed, Trending Showcase & Mastering LUFS** | `DONE` | **Producer Profiles `/creators/:id`** & Directory `/creators` (`users.bio`, `PATCH /api/creators/me`); **Follow Graph** (`creator_follows`, Feed `Đang theo dõi`, nút `Theo dõi`); **Trending Showcase Sort** (`recent \| trending \| likes \| plays`); **Mastering LUFS Targets** (`-9 Club \| -14 Streaming \| -16 Apple`) trên Console Mixer, Publish & Export | `mvn -B package` **`44/44`** (`CreatorFollowAndLufsTests` PASS), `vite build` **`2174` modules**, Live HTTP Proxy `live_phase10b_test.mjs` **7/7 PASS**, Chrome E2E (`3fcb5d96` + `f77a4067`): **ALL PASS**, `/creators/:id` & `/share` Lighthouse Accessibility **`100/100`**, **`0` errors/warnings, `0` HTTP `>= 400`** |
| **Phase 10A** | **Version Checkpoints, Per-Track Lock, Room Chat & Remix Lineage** | `DONE` | **Named Project Version Checkpoints** (`project_versions`, `/api/projects/{id}/versions`, restore phát live WS `state_sync`); **Per-Track Soft Locks** (`track_lock`, tự mở khóa khi rớt WS) & **Live Room Chat** (`room_chat`, `chat_history` 50 tin); **Remix Attribution Lineage** (`remixed_from` trên `/share/:slug`) | `mvn -B package` `45/45`, Docker `test_worker.py` `17/17`, Live E2E `21/21`, Chrome E2E (`64545b6a`) |
| **SOLID & Copilot v2** | **Tái cấu trúc SOLID & AI Copilot v2 (Multi-Turn, 10-Topic RAG, Rich Markdown)** | `DONE` | Tách `MasterAudioExportService`, `ReleaseDtoMapper`, Strategy `LlmProviderClient`, `ProjectVersionRepository`, `CreatorSocialRepository`; Frontend tách `http.ts`, `collab/*`, `mixer/*`, `StudioPublishModal`, `CoachMarkdown`/`CoachMessageBubble`/`CoachComposerBar`; **Multi-Turn Tool Calling**, **`CoachAudioInspector`**, **`CoachMusicAdvisor`**, Slash `/` 12 lệnh, `/api/coach/chat/audio` `<= 20 MB` | `mvn -B package` `46/46`, `vite build` `2186` modules, Live Proxy `6/6`, Chrome E2E (`12e32b8b`) `100/100` a11y |
| **Beat 60-Bar & Web Complete** | **Prompt-to-Beat 60-Bar, `GlobalMiniPlayer`, Full-Track FX Send & Containerized Frontend** | `DONE` | Chế độ `beat_prompt` & `structure_preset="extended"` (`60` bars / 10 sections), `GENRE_INSTRUMENTS` + `JobBudget` fast-fail; **`GlobalMiniPlayer`**, `PlaybackProvider`, `ErrorBoundary`, `NotFoundPage` (`404`), Mobile Nav `< 640px`, `StudioShortcutsModal` (`?`), mở khóa `FX SEND` toàn kênh, `<= 256` bars & service `frontend` (`--profile full`, 7 services) | `mvn -B package` `47/47`, `test_worker.py` `18/18`, `vite build` `2191` modules, Chrome E2E (`da5a0f9f`, `924d97d9`) |
| **R1–R3 Gemini Vocal Booth** | **R1 Vocal Booth, R2 Gemini Interactions + TTS Vocal Synthesis, R3 Mobile/Ownership** | `DONE` | **`VocalSongwritingPanel.tsx`** (`countInBars`, `overdubAnchorMode`, bù trễ, Bản Đồ Khoảng Vào Beat); **`GeminiProviderClient`** `/v1beta/interactions` + TTS/Vocal (`gemini-3.8-flash-tts`, `lyria-3.5`) + **`VocalSynthesisService`** (`POST /api/studio/synthesize-vocal`); R3 `draftHelpers`, `projectOwnership`, `releaseMetadata` | `mvn -B package` `53/53`, `vite build` `2195` modules, `r3_helpers.test.mjs` `4/4`, Playwright Live Gemini `11/11` |
| **20-Agent Hardening** | **Tăng cường Ổn định, Hiệu năng & Bảo mật Toàn Stack (15/20-Agent Audit)** | `DONE` | Nâng timeout bước Multi-Agent lên **`120s`** (`SseEmitter(120_000L)`), vá OOM preview 60-bar, tăng cường DSP/security/collab/WebAudio/IDB (`4f9b24f`, `b726b17`, `e4b07f5`, `e788f6e`), chuẩn hóa `FluidR3_GM.sf2` | Commits `4f9b24f`, `b726b17`, `e4b07f5`, `e788f6e` trên `main` |
| **Phase 11A** | **MIDI Humanizer, Swing, Chord Voicing/Arp & Section Drum Fills** | `DONE` | **`MidiHumanizer.java`** (`humanize`, `revoiceChords` Drop-2/Open/Octave, `arpeggiateChords`, `addSectionTurnaroundFills`); `POST /api/studio/midi-transform`; nút `Humanize`/`Voicing`/`Arp` (`PianoRollEditor`) & `+ Fill`/`Swing` (`StepSequencer`); **2 Copilot Tools** (`humanize_track`, `transform_midi` $\rightarrow$ **29 Tools**) | Commit `8d9bb75`, `MidiHumanizerTests.java` (7 `@Test`), `midi_transforms.test.mjs` |
| **Phase 11B** | **Pro Audio FX Rack & Master Bus FX (`set_fx_rack` Tool #30)** | `DONE` | FX kênh (`comp_threshold_db`, `comp_ratio`, `stereo_width`, `sidechain_duck`, `saturation` Drive) & Master Bus (`master_comp_amount` Glue, `master_stereo_width`, `master_warmth`); đồng bộ Web Audio (`player.ts`), Python Worker (`schemas.py`, `exporter.py`, `renderer.py`), `JavaAudioFallbackService`, `MixerChannelStrip`/`MixerMasterStrip`, `fxHelpers.ts` & **Tool #30 `set_fx_rack`** | `test_phase11_fx.py` (`28` worker pytest), `Phase11FxCollabCloudTests` (`7` `@Test`), `phase11_helpers.test.mjs` |
| **Phase 11C** | **Collab Sub-Note `midi_delta` Sync & `webrtc_signal` Voice Room (P2P)** | `DONE` | WebSocket `/ws/collab` thêm frame **`midi_delta`** (`upsert`/`delete`/`replace` đồng bộ sub-note qua `mergeMidiDeltaNotes`) & **`webrtc_signal`** (`voice_state`, `offer`, `answer`, `ice` relay P2P qua `CollabRoomService.sendToClient`); UI **Voice Room (WebRTC P2P)** trong `CollabLockChatTab.tsx` + `useStudioCollab.ts` | `CollabPhase9Tests` (`3` `@Test`), `phase11_helpers.test.mjs` (`mergeMidiDeltaNotes`) |
| **Phase 11D** | **Account Security, JSON Data Export, S3 Presigned URLs, OAuth2 Readiness & `/api/health` Telemetry** | `DONE` | **`POST /api/auth/change-password`**, **`GET /api/auth/export-data`** (kèm UI trên `/settings`), **`ObjectStorageService.createPresignedGetUrl`** (AWS SigV4 query presign + `presigned_urls_supported`), **OAuth2 readiness** (`OAUTH_GOOGLE_CLIENT_ID`/`OAUTH_GITHUB_CLIENT_ID` -> `OAuth Env Configured (Local Sandbox Fallback)` / `Local Sandbox Mode` trên `/login`), và **`/api/health`** `cloud.phase: "11A-11D"` | **69 `@Test` across 12 backend classes**, **28 `audio-worker` pytest**, **10 frontend tests** |

---

## 2. Sơ đồ Tiến hóa Kiến trúc qua Các Phase

```mermaid
flowchart LR
    P1["Phase 1: MVP Pipeline - Hum, Denoise, AutoTune, Beat"] --> P2["Phase 2: Full Song & Overdub - Clips, Fit Check, Stems"]
    P2 --> P3["Phase 3: Pro DAW-lite - Piano Roll, Chords, Auto-Tune Pro"]
    P3 --> P4["Phase 4: Pro DAW & Persisted FX - 3-Band EQ, Send FX, CRUD"]
    P4 --> P5["Phase 5: Polish & Security - FL Clips, 4-Mode Bot, DoS Guards"]
    P5 --> P6A["Phase 6A: Global Copilot - 5 Pages, 22 Tools, SSE, Multimodal"]
    P6A --> P6B["Phase 6B: Stems & Automation - Vocal/Beat Stems, 5-Param Auto, 24 Tools"]
    P6B --> P7["Phase 7: Pro DSP & Hardware - Pitch Curve, WebMIDI, Custom .sf2, Undo x50"]
    P7 --> P8["Phase 8: Hybrid Cloud SaaS - JWT Auth, Postgres/H2, MinIO S3, Share"]
    P8 --> P9["Phase 9: Realtime Collab & Showcase - WS /ws/collab, Bar Notes, Likes/Comments"]
    P9 --> P10B["Phase 10B: Creators & LUFS - /creators/:id, Trending, Follow, -9/-14/-16 LUFS"]
    P10B --> P10A["Phase 10A: Checkpoints, Lock & Lineage - Versions, Track Locks, Chat, Remix"]
    P10A --> SOLID["SOLID, Copilot v2 & 60-Bar Beat - GlobalMiniPlayer, R1-R3 Vocal Booth, 20-Agent Hardening"]
    SOLID --> P11A["Phase 11A: MIDI Humanizer - Swing, Voicing, Arp, Drum Fills, 29 Tools"]
    P11A --> P11B["Phase 11B: Pro Audio FX Rack - Comp, Width, Duck, Drive, Master FX, 30 Tools"]
    P11B --> P11C["Phase 11C: Collab v2 - midi_delta Sub-Note Sync & WebRTC Voice Room"]
    P11C --> P11D["Phase 11D: Cloud Enterprise Readiness - Password, Export, Presigned S3, OAuth2, Telemetry"]
```

---

## 3. Chi tiết Nhiệm vụ của Từng Phase

### Phase 1 — MVP Core Pipeline (Option B) (`DONE`)
- **Mục tiêu:** Xây dựng nền tảng Single-User Local App chạy trọn luồng cốt lõi từ ngân nga đến bản phối hoàn chỉnh trên 4 tầng (`React 19 + Vite`, `Java 21 Spring Boot`, `Python FastAPI audio-worker`, `Redis`), vẫn hoạt động tốt kể cả khi thiếu LLM key hoặc worker Docker nhờ Fallback cục bộ.
- **Chức năng chính:**
  - Thu âm Mic trực tiếp (`.wav` qua `encodeBlobToWav`) hoặc upload audio (`.wav`, `.mp3`, `.m4a`, `.ogg`, `.flac`, dài `3s..300s`, `<= 50 MB`) trên `/create`.
  - Lọc ồn **AI Denoise** (`noisereduce` + highpass `80 Hz`) & nghe so sánh **Giọng mộc (`Dry Check`)** vs **Raw**.
  - **Audio Analyzer** trích xuất **BPM (`40–220`)**, **Key/Scale** (gồm giáng `Eb`, `Ab`, `Bb`), **Time Signature**, và **`raw_melody_midi`**.
  - **Auto-Tune** bảo toàn **Formant Cepstral** với 4 preset nhanh (`off`, `natural`, `balanced`, `modern`).
  - **Multi-Agent Orchestrator** (`LlmAdapter` Dual Gemini/OpenAI/Mock, `ComposerAgent`, `ArrangerAgent`, `QaReviewerAgent` max 2 vòng QA + Best-effort Fallback, timeout `60s` ở baseline Phase 1 — về sau nâng lên `120s`, nút `Cancel`, SSE `/api/jobs/{jobId}/events`) chạy chế độ `Preserve Original` + `Accompaniment Only`.
  - **Quick Preview** so sánh Giọng mộc + Beat / Auto-Tune / AI Mix, **Master Limiter `<= -1.0 dBFS`**, Export `WAV`/`MP3`/`.mid`/`.aimusic`, và lưu 2 tầng (`IndexedDB` tối đa 5 draft + `Redis`/In-Memory TTL kèm Undo ban đầu 20 bước).
- **Thành phần tiêu biểu:** `CreatePage.tsx`, `HomePage.tsx`, `SettingsPage.tsx`, `LibraryPage.tsx`, `indexeddb.ts`, `player.ts`, `AgentOrchestrator.java`, `AudioWorkerClient.java`, `JavaAudioFallbackService.java`, `audio-worker/app/services/{denoise,analyzer,autotune,renderer,exporter}.py`.

---

### Phase 2 — Full Song, Hybrid Clips, Overdub Fit Check & Lyric/Coach (`DONE`)
- **Mục tiêu:** Mở rộng từ đoạn nhạc đệm ngắn sang **bài hát đầy đủ cấu trúc**, kết hợp chỉnh sửa **Audio Clips** và tương tác trực tiếp với **AI Lyricist / Coach**.
- **Chức năng chính:**
  - *AI Enhance Melody* (phát triển giai điệu thêm passing notes) và *Full Song Structure* (`structure_preset`: `short` 4 đoạn hoặc `standard` có thêm **`Bridge`**, mặc định đặt mô-típ người dùng vào **Chorus**).
  - Cắt ghép Audio/MIDI Clip trên Timeline (`Split`, `Trim`, `Offset/Move`, `Fade In/Out`) và upload clip phụ (`POST /api/audio/clip-upload` cho track `vocal`/`texture`).
  - **AI Auto-Trim Vocal** (`POST /api/studio/auto-trim-vocal`) tự rút khoảng lặng đầu/cuối và căn khớp nhịp.
  - **Vocal Overdub + AI Fit Check** (`POST /api/studio/overdub-fit-check`): thu hát đè trực tiếp lên beat đang phát, trả về `timing_offset_ms`, `pitch_issues[]`, `gain_suggestion` kèm các nút **1-Click Fixes** (dịch nhịp, bật Auto-Tune, chỉnh Gain).
  - **Per-Track Regenerate** (`POST /api/jobs/regenerate-track`): tạo lại riêng 1 track mà không đụng các track đã khóa (`locked: true`), xuất gói **Stems `.zip`** đồng độ dài từ `00:00`.
  - **Lyricist & AI Coach (`Studio`)**: Gợi ý lời bài hát theo Section (`POST /api/lyrics/suggest`), Lyric Pad kèm đồng bộ Karaoke và chat cơ bản với AI (`POST /api/coach/chat`).

---

### Phase 3 — Pro DAW-lite & Auto-Tune Chuyên sâu (`DONE`)
- **Mục tiêu:** Cung cấp công cụ chỉnh sửa nốt nhạc, hòa âm và mix sâu ngang tầm DAW rút gọn ngay trên trình duyệt.
- **Chức năng chính:**
  - **Piano Roll Editor (`PianoRollEditor.tsx`)**: Soạn/chỉnh nốt từ **C1–C7**, tô sáng nốt đúng Scale (**Scale Highlight**), **Quantize** (`1/4`, `1/8`, `1/16`), thanh chỉnh **Velocity** và nghe thử từng nốt.
  - **Chord & Section Timeline**: Cho phép sửa hợp âm từng ô nhịp và bấm **Re-arrange** (`POST /api/jobs/rearrange`) để `ArrangerAgent` đồng bộ lại Bass & Harmony (bảo toàn `locked_tracks`).
  - **Auto-Tune Pro Controls**: Chỉnh thủ công Key/Scale (kể cả `pentatonic_*`), **Retune Speed (`ms`)**, **Humanize**, **Dry/Wet Mix (`%`)** và **Auto-Follow Project Key**.
  - **AI Auto-Mix** (`POST /api/studio/auto-mix`) tự cân bằng Gain/Pan và bật Master Limiter (`<= -1.0 dBFS`), cùng xuất file **`.mid` chuẩn DAW** nhúng Meta Events (`Tempo 0x51`, `Time Sig 0x58`, `Key Sig 0x59`).

---

### Phase 4 — Pro DAW Redesign, Persisted EQ + Send FX Bus & Full CRUD (`DONE`)
- **Mục tiêu:** Chuyển giao diện sang chuẩn **Pro DAW Workstation**, tách phát Web Audio độc lập từng track kèm hiệu ứng EQ/FX bền vững, và hoàn thiện 100% thao tác CRUD.
- **Chức năng chính:**
  - **Pro DAW Hardware Dark UI:** Bố cục Activity Rail + Top Transport cố định (hỗ trợ nhịp `4/4`, `3/4`, `6/8`) + Left Browser Drawer + Arrangement + Bottom Dock co giãn/phóng to (**Step Sequencer**, **Piano Roll**, **Console Mixer**, **Auto-Tune**, **Lyrics**).
  - **Multi-Track Audio & Persisted EQ + FX Bus:** Tách playback Studio khỏi buffer mix tĩnh, synth Web Audio phân biệt nhạc cụ (`electronic_808`, `lofi_kit`, `synth_bass`, `warm_pad`, `flute`...), đồng bộ **3-Band EQ (`low_db`, `mid_db`, `high_db`)**, **Vocal Carve 2.2 kHz (`-2.5 dB`)**, và **Send FX Bus (`BUS A Hall Reverb` + `BUS B Tempo-Synced Delay`)** thống nhất giữa Web Audio (`player.ts`), Python `audio-worker` (`fftconvolve`/RBJ) và `JavaAudioFallbackService`.
  - **Full CRUD & Hạ tầng Compose `music`:** Hoàn thiện Xóa/Nhân bản Session (`DELETE /api/projects/{id}` trên Home/Library), `+ Track`/Xóa track, Xóa hợp âm (`×`), Section `Energy%`, Step Sequencer (`Xóa hết`), Piano Roll (`Copy` nốt), Lyrics (`+ Thêm dòng`, sửa `section`/`bar`, `Xóa dòng`); gom Docker Compose về 1 nhóm `music` (`ai-music-redis` `:16379` + `ai-music-audio-worker` `:8001`), hỗ trợ Gemini key mới (`AQ...`) qua `x-goog-api-key` và nút **Test API Key** (`POST /api/health/llm-test`).

---

### Phase 5 — Production Optimization, FL Clip Frames, 4-Mode Chatbot & Security Hardening (`DONE`)
- **Mục tiêu:** Đưa hệ thống đạt mức ổn định Production cho môi trường cá nhân: tối ưu hiệu năng bundle/bộ nhớ, nâng thẩm mỹ khung clip chuẩn FL Studio, mở rộng Chatbot 4 vai trò và siết bảo mật/chống DoS.
- **Chức năng chính:**
  - **Tối ưu & Modular hóa Frontend:** `React.lazy` + `Suspense` cho 5 routes (`App.tsx`, main chunk ~`303.55 kB`), tách `QuickStudioView.tsx` & `ConsoleMixerPanel.tsx`, thêm monotonic `saveSeqRef` chống race condition khi lưu, xác nhận xóa 2 bước nội tuyến, **Auto-Rehydrate audio từ IndexedDB** lên Backend khi Redis TTL hết hạn (`rehydratedProjectIdsRef`), precompute Cepstral lifter (`autotune.py`) và xóa dead code dư thừa.
  - **FL Studio 12 Playlist Clip Frames:** `WaveformClipCanvas.tsx` (đa giác sóng đối xứng `<= 480` mẫu) và `TimelineEditor.tsx` (khung tiêu đề `17px`, thân trong suốt thấy lưới nhịp 4 ô nhịp/beat, làn `Dynamics Automation Envelope` kéo chỉnh `section.energy`, MIDI Pattern tự tách theo Section & đánh nhãn biến thể `#2`).
  - **AI Music Chatbot 4 Chế độ & Gemini `3.8 Flash`:** Đổi model mặc định sang **`gemini-3.8-flash`** (tự fallback HTTP `404` trong `LlmAdapter`), nâng cấp `CoachLyricistAgent` thành 4 chế độ (`producer`, `arrangement`, `lyricist`, `mix`) kèm 6 lượt lịch sử.
  - **Security & DoS Hardening:** Bind port Docker về `127.0.0.1`, thu hẹp `CorsConfig`, thêm `SecurityHeadersFilter` (`nosniff`, `DENY`, `no-referrer`, `Permissions-Policy`), che API key trong log lỗi `LlmAdapter`, giới hạn upload trước khi đọc RAM (`55 MB` Servlet, `_read_upload_bounded` `413` trên worker), chống Zip Bomb (`<= 64` entries / `<= 60 MB` entry / `<= 120 MB` tổng) & Path Traversal, import `.aimusic` (backend endpoint mặc định `overwrite=true`, FE client truyền `overwrite=false`), và chặn `total_bars > 256` (`HTTP 400`).

---

### Phase 6A — Global Full-Spectrum AI Copilot, SSE Streaming & Multimodal (`DONE`)
- **Mục tiêu:** Biến AI Chatbot từ công cụ phụ trong Studio thành **Copilot toàn ứng dụng** có khả năng hiểu ngữ cảnh toàn bài, nghe audio, giải thích chi tiết và đề xuất/thực thi mọi thao tác qua công cụ chuẩn.
- **Chức năng chính:**
  - **Global Copilot trên cả 5 trang:** Đưa `AiCoachChatDrawer.tsx` vào `AppShell.tsx` + `ProjectProvider.tsx` (chạy trên `/`, `/create`, `/library`, `/settings`, `/studio/:id`) cùng store **`chat_threads` (`IndexedDB v2`)** lưu hội thoại bền vững qua F5 reload.
  - **Mini-RAG & Native Function Calling (22 Tools):** `DawPlaybook.java` truy hồi playbook tiếng Việt không dấu (NFD), `LlmAdapter.generateWithTools` & `generateAudioWithTools` gọi Gemini `functionDeclarations` / OpenAI `tools` (EQ/FX, Mastering LUFS, quản lý Track/Nhạc cụ/Điệu trống, Transport Play/Stop/Undo, chuyển trang `navigate_route`, chuyển `Quick | Pro DAW`, tạo Template, Export `.mid`/`.wav`/`.aimusic`, Health Check, Clear Cache).
  - **Holistic Audit, Apply All & 1-Click Revert:** Khi người dùng hỏi *"AI làm được gì / đề xuất mọi thứ"*, Copilot quét toàn bộ project để trả về kế hoạch tổng thể theo **4 bước**, cho phép bấm **`Áp dụng tất cả`** và **`Hoàn tác` (1-Click Revert)** tức thì.
  - **SSE Streaming & Multimodal Audio/Voice:** Thêm `POST /api/coach/chat/stream` (`text/event-stream`: `chunk`/`actions`/`done`), `POST /api/coach/chat/audio` (`<= 10 MB`, `413` guard), thu âm Mic WAV / Web Speech `vi-VN`, và toggle **`Gửi kèm Vocal để AI nghe`**.

---

### Phase 6B — Stem Separation, Multi-Param Automation & A/B Chord Audition (`DONE`)
- **Mục tiêu:** Bổ sung khả năng tách nhạc/giọng cho file ghép sẵn, tự động hóa nhiều tham số mix theo thời gian thực và nghe thử nhanh hợp âm trước khi sửa bài.
- **Chức năng chính:**
  - **Stem Separation (Vocal + Beat):** `stems.py` (`separate_vocal_and_beat` dùng `librosa` HPSS + Mid-Side + Bandpass + `-1.0 dBFS` limiter), `JavaAudioFallbackService.separateStemsFallback`, `AudioWorkerClient.separateStems`, và endpoint `POST /api/studio/separate-stems` (`POST /internal/audio/separate-stems`).
  - **Multi-Param Web Audio Automation:** Mở rộng `TrackState.automation` trong `TrackState.java` / `schemas.py` cho **`volume`**, **`pan`**, **`filter`** (lowpass `380–20000 Hz`), **`reverb`**; thêm thanh chuyển **`DYN | VOL | PAN | FILT | REVERB`** trong `TimelineEditor.tsx` và áp dụng bằng `AudioParam.linearRampToValueAtTime` trên Web Audio (`player.ts`).
  - **A/B Chord Progression Audition & 24 Tools:** Thêm `engine.auditionChordProgression` (`player.ts`) cùng nút **`Nghe thử`** trực tiếp trong `StudioPage.tsx` và `AiCoachChatDrawer.tsx`; bổ sung 2 Copilot tools **`separate_stems`** và **`set_automation`** (nâng tổng số lên **24 Native Tool Actions**).

---

### Phase 7 — Visual Pitch Curve Editor, WebMIDI, Custom `.sf2` SoundFont & Undo 50 (`DONE`)
- **Mục tiêu:** Hoàn thiện bộ công cụ chỉnh sửa cao độ trực quan chuẩn DAW chuyên nghiệp, hỗ trợ phần cứng MIDI ngoài, bộ tiếng tùy biến và bộ nhớ Undo sâu.
- **Chức năng chính:**
  - **Visual Pitch Curve Editor (`PitchCurveEditor.tsx`):** Cho phép tinh chỉnh cao độ bán âm (**semitone nudge**) và bám scale (**scale snap**) từng nốt/âm tiết ngay trong tab **`Auto-Tune DSP`** trên Studio.
  - **Hardware WebMIDI Keyboard (`webmidi.ts`):** Hook `useWebMidi` kết nối bàn phím MIDI vật lý qua `navigator.requestMIDIAccess`, hiển thị badge **`WebMIDI`** và cho phép ghi nốt trực tiếp trong `PianoRollEditor.tsx`.
  - **Custom `.sf2` SoundFont Upload:** Hỗ trợ nạp SoundFont `.sf2` tùy chọn (`<= 50 MB`, kiểm tra header `RIFF`/`sfbk`) qua [SettingsPage.tsx](file:///d:/Music/frontend/src/pages/SettingsPage.tsx) $\rightarrow$ `POST /api/audio/soundfont` $\rightarrow$ `POST /internal/audio/soundfont` ([renderer.py](file:///d:/Music/audio-worker/app/services/renderer.py)), và phản ánh `custom_soundfont_active` trong `GET /api/health`.
  - **50-Step Undo Stack:** Nâng giới hạn lịch sử hoàn tác từ 20 lên **50 bước** (`DEFAULT_MAX_UNDO = 50` trong `ProjectStateStore.java` và `slice(-49)` trong `StudioPage.tsx`).

---

### Phase 8 — Multi-User Cloud Workspace & Publishing (Hybrid Web SaaS) (`DONE`)
- **Mục tiêu:** Chuyển đổi từ ứng dụng local cá nhân sang kiến trúc **Hybrid Cloud SaaS** đa người dùng (dùng ngay ở chế độ Guest hoặc đăng nhập Cloud JWT), lưu bền vững đa tầng (DB + Object Storage audio), kiểm soát Quota và xuất bản Master công khai.
- **Chức năng đã triển khai:**
  - **Hybrid Guest + HS256 JWT Auth, Logout Revocation & Full Controller Ownership (`JwtService`, `AuthInterceptor`, `AuthController`, `CloudProjectAccessService`, `AuthProvider`, `AuthModal`, `LoginPage`):** Đăng ký/đăng nhập PBKDF2 + JWT `Authorization: Bearer` (qua `/login`, `/register` hoặc `AuthModal`), Local OAuth Sandbox (`Google`/`GitHub`), nút **Đăng nhập / Đăng xuất** 1 chạm trên Top Bar & Studio, thu hồi `jti` khi `POST /api/auth/logout` vào bảng `revoked_tokens` (trả `401` nếu replay token cũ), bảo vệ quyền sở hữu `HTTP 403` + auto-rehydrate trên mọi controller (`Projects`, `PublishShare`, `Audio`, `Jobs`, `Studio`), chống giả mạo `owner_id` khi Remix/Duplicate, và tự đồng bộ lại `HomePage`/`LibraryPage` khi đổi phiên auth.
  - **PostgreSQL + Embedded H2 Fallback (`CloudDatabaseService`) & MinIO S3 + Local Fallback Audio Durability (`ObjectStorageService`, `ProjectStateStore`):** Lưu bền vững `users`, `cloud_projects`, `published_releases`, `.aimusic`/Master audio và **tự khôi phục `mem://...` audio refs từ S3 (`assets/...`) khi Redis TTL hết hạn**; xóa project tự động dọn cascade `published_releases` + S3 assets.
  - **Quota Storage/Rate-Limit (`QuotaRateLimitService`, `SettingsPage`) & Caddy HTTPS (`infra/Caddyfile`):** Kiểm soát hạn mức AI Generate & Export/Publish theo ngày (`HTTP 429`), cộng dồn `storage_used_bytes` khi upload/tách stem, hiển thị **3 thanh tiến độ Quota** trên `/settings`, và tích hợp `postgres`, `minio`, `caddy` (`:8443`) vào `docker-compose.yml`.
  - **Public Demo Showcase & Workspace Library (`PublishShareController`, `SharePage.tsx`, `LibraryPage.tsx`):** Xuất bản **FLAC Lossless / MP3 / WAV** kèm **ID3/Vorbis tags**; lọc Kho Session theo **Workspace Scope (`all|mine|public`)** + nút **Ẩn Share**; trang `/share` & `/share/:slug` hỗ trợ **Tìm kiếm, Lọc thể loại, Phân trang**, đếm lượt nghe, nút **Thu hồi Publish** cho tác giả và **Remix trong Studio** gán sạch quyền cho người remix.

---

### Phase 9 — Realtime Studio Collaboration & Community Demo Showcase (`DONE`)
- **Mục tiêu:** Cho phép nhiều người dùng cùng mở một Studio Session để cộng tác thời gian thực qua WebSocket và biến `/share` thành Community Demo Showcase có tương tác **Thích** & **Bình luận theo mốc thời gian**.
- **Chức năng chính:**
  - **Spring WebSocket `/ws/collab` (`WebSocketConfig.java`, `CollabRoomService.java`, `CollabWebSocketHandler.java`, Vite `/ws`, Caddy `/ws/*`):** Cấu hình frame buffer **`2 MB`**, xác thực JWT + invite `room_code`, đồng bộ danh sách peer + cursor (`bar`, `track_id`, màu peer), phát **`state_sync`** chống echo (`skipNextCollabBroadcastRef`), **`transport_cue`**, và hỗ trợ `GET/POST/DELETE /api/studio/{id}/collab/session`.
  - **Studio Collab Drawer & Pinned Bar Notes (`CollabController.java`, `useStudioCollab.ts`, `StudioCollabPanel.tsx`):** Ngăn kéo `Collab` trên Top Transport để tạo/copy/thu hồi link `?collab=col_...`, gửi `Cue Bar X`, ghim/lọc/đánh dấu xong/xóa **Ghi chú theo Ô nhịp** (`studio_bar_comments` via REST + WS `bar_comment_event`), và chuẩn hóa Lighthouse Accessibility `/studio` lên **`100/100`**.
  - **Showcase Likes & Timestamp Comments (`CloudDatabaseService.java`, `PublishShareController.java`, `SharePage.tsx`):** Thêm bảng **`release_likes`** & **`release_comments`**, nút **Thích** (`POST /api/share/{slug}/like`), form bình luận gắn mốc giây & ô nhịp (`mm:ss` / `Bar`), vạch đánh dấu tương tác ngay trên thanh tiến độ `<audio>`, click nhảy tới đúng giây đó, bảo vệ `403` khi xóa & dọn cascade khi xóa project.

---

### Phase 10B — Creator Profiles, Follow Feed, Trending Showcase & Mastering LUFS Targets (`DONE`)
- **Mục tiêu:** Biến Showcase công khai thành mạng cộng đồng Producer hoàn chỉnh (hồ sơ cá nhân, theo dõi lẫn nhau, Feed riêng & bảng Trending) và trao quyền chọn mục tiêu âm lượng Mastering chuẩn công nghiệp ngay trên Studio.
- **Chức năng chính:**
  - **Creator Profiles & Directory ([CreatorController.java](file:///d:/Music/backend/src/main/java/com/aimusic/studio/controller/CreatorController.java), [CreatorProfilePage.tsx](file:///d:/Music/frontend/src/pages/CreatorProfilePage.tsx)):** Trang bảng xếp hạng `/creators` & hồ sơ `/creators/:creatorId` (thống kê Followers, Following, Bản phát hành, Tổng lượt phát, Tổng lượt thích), tùy biến tên & Bio (`PATCH /api/creators/me`, chặn Guest `401`), liên kết nhanh `Hồ sơ` từ Top Bar ([AppShell.tsx](file:///d:/Music/frontend/src/components/layout/AppShell.tsx)).
  - **Follow Graph & Feed Đang theo dõi ([CloudDatabaseService.java](file:///d:/Music/backend/src/main/java/com/aimusic/studio/cloud/CloudDatabaseService.java), [SharePage.tsx](file:///d:/Music/frontend/src/pages/SharePage.tsx)):** Bảng `creator_follows`, nút **Theo dõi / Đang theo dõi** trên `/creators/:id` & `/share/:slug` (chặn tự follow `400`), chuyển Feed **`Khám phá tất cả | Đang theo dõi`** (`scope=following`), thanh Top Producers spotlight, và sửa lỗi `TrackArtwork.tsx` (`>>>` unsigned shift).
  - **Trending Sort & Mastering LUFS Targets ([PublishShareController.java](file:///d:/Music/backend/src/main/java/com/aimusic/studio/controller/PublishShareController.java), [ExportAudioRequest.java](file:///d:/Music/backend/src/main/java/com/aimusic/studio/model/dto/ExportAudioRequest.java), [ConsoleMixerPanel.tsx](file:///d:/Music/frontend/src/components/studio/ConsoleMixerPanel.tsx), [StudioPage.tsx](file:///d:/Music/frontend/src/pages/StudioPage.tsx)):** Hỗ trợ `sort=recent|trending|likes|plays` (Trending weighted `likes * 3 + plays`) và tùy chọn **`-9.0 LUFS` (Club/EDM) | `-14.0 LUFS` (Streaming) | `-16.0 LUFS` (Apple)** trực tiếp trên Console Mixer, Publish modal và Export.

---

### Phase 10A — Named Version Checkpoints, Per-Track Collab Lock, Live Room Chat & Remix Lineage (`DONE`)
- **Mục tiêu:** Bảo toàn lịch sử phối khí qua các mốc snapshot đặt tên (`Checkpoints`), chống xung đột chỉnh sửa nhiều người trên cùng một track (`Per-Track Lock` + `Live Room Chat`) và giữ minh bạch nguồn gốc Remix trên Showcase.
- **Chức năng chính:**
  - **Named Version Checkpoints ([ProjectVersionController.java](file:///d:/Music/backend/src/main/java/com/aimusic/studio/controller/ProjectVersionController.java), [CloudDatabaseService.java](file:///d:/Music/backend/src/main/java/com/aimusic/studio/cloud/CloudDatabaseService.java)):** Lưu snapshot có nhãn tại thời điểm bất kỳ (`project_versions`), xem lịch sử trong drawer tab **`Versions`**, khôi phục 1 chạm (`POST .../restore` phát live `state_sync`), và tự xóa khi xóa project.
  - **Per-Track Soft Locking & Live Room Chat ([CollabRoomService.java](file:///d:/Music/backend/src/main/java/com/aimusic/studio/collab/CollabRoomService.java), [CollabWebSocketHandler.java](file:///d:/Music/backend/src/main/java/com/aimusic/studio/collab/CollabWebSocketHandler.java), [StudioCollabPanel.tsx](file:///d:/Music/frontend/src/components/studio/StudioCollabPanel.tsx)):** Giữ khóa mềm theo từng Track (`track_lock`) chặn xung đột giữa các peer và tự nhả khóa khi peer đóng kết nối, kèm khung chat phòng realtime (`room_chat`, `chat_history` 50 tin).
  - **Remix Attribution Lineage ([ProjectState.java](file:///d:/Music/backend/src/main/java/com/aimusic/studio/model/ProjectState.java), [SharePage.tsx](file:///d:/Music/frontend/src/pages/SharePage.tsx)):** Tự lưu `remixed_from` (`share_slug`, `title`, `artist`, `owner_id`) khi bấm **Remix trong Studio** và hiển thị liên kết **`Remix từ ...`** ngay trên trang `/share/:slug`.

---

### SOLID, Copilot v2, Prompt-to-Beat 60-Bar, GlobalMiniPlayer & R1–R3 Gemini Vocal Booth (`DONE`)
- **Tái cấu trúc SOLID (`REF-SOLID-01`):** Tách `MasterAudioExportService`, `ReleaseDtoMapper`, Strategy Pattern `LlmProviderClient` (`GeminiProviderClient`, `OpenAiProviderClient`, `LlmHttpUtils`), `FrameHandler` map trong `CollabWebSocketHandler`, `ProjectVersionRepository`, `CreatorSocialRepository`; Frontend tách `http.ts`, `collab/*`, `mixer/*`, `StudioPublishModal.tsx` và nâng Accessibility lên `100/100`.
- **AI Copilot v2 (`COPILOT-V2-01`):** Hỗ trợ Multi-Turn Tool Calling (`generateConversationWithTools`), 10 chủ đề RAG (`DawPlaybook`), `CoachAudioInspector` + `CoachMusicAdvisor`, rich Markdown (`CoachMarkdown`, `CoachMessageBubble`, `CoachComposerBar` với `/` slash menu 12 lệnh), và nâng giới hạn upload `/api/coach/chat/audio` lên **`<= 20 MB`**.
- **Prompt-to-Beat 60-Bar, `GlobalMiniPlayer` & Web Complete (`BEAT-FULL-01`, `WEB-COMPLETE-01`, `WEB-AUDIT-FIX-01`):** Hỗ trợ `beat_prompt` với `structure_preset="extended"` (**60 bars / 10 sections** kèm `Pre-Chorus` ×2 & `Bridge`, tối đa toàn Studio `<= 256` bars), `GENRE_INSTRUMENTS`, `JobBudget` fast-fail; thêm **`GlobalMiniPlayer.tsx`**, `PlaybackProvider.tsx`, `ErrorBoundary.tsx`, `NotFoundPage.tsx` (`404`), Mobile Nav `< 640px`, `StudioShortcutsModal.tsx` (`?`), mở khóa `FX SEND` trên mọi track, và đóng gói container `frontend` (`--profile full`, nâng tổng Docker Compose lên **7 services**).
- **R1–R3 Gemini Vocal Booth & 20-Agent Hardening (`VOCAL-GEMINI-R123-01`, `HARDEN-20A-01`):** Thêm `VocalSongwritingPanel.tsx` (R1 Vocal-over-Beat Booth, `countInBars`, `overdubAnchorMode`, bù trễ, Bản Đồ Khoảng Vào Beat), R2 Gemini `/v1beta/interactions` + TTS/Vocal Synthesis (`VocalSynthesisService.java`, `POST /api/studio/synthesize-vocal`), R3 ownership auto-clone & mobile hardening, nâng timeout bước Multi-Agent lên **`120s`** (`JOB_TIMEOUT_SECONDS=120.0`, `SseEmitter(120_000L)`), vá OOM preview 60-bar và dùng SoundFont mặc định **`FluidR3_GM.sf2`**.

---

### Phase 11A — Pro Beat MIDI Humanizer, Swing, Chord Voicing/Arp & Section Drum Fills (`DONE`)
- **Mục tiêu:** Làm mềm và tăng độ biểu cảm cho các track MIDI thay vì cứng theo lưới máy, hỗ trợ biến tấu hợp âm & fill chuyển đoạn chỉ bằng 1 chạm hoặc qua Copilot.
- **Chức năng chính:**
  - **`MidiHumanizer.java` & `ArrangerAgent.java`:** Triển khai `humanize` (Swing + micro-timing jitter + velocity variation), `revoiceChords` (**Drop-2**, **Open**, **Octave Up/Down**), `arpeggiateChords` (**`up`**, **`down`**, **`up_down`**, **`broken_chill`**) và `addSectionTurnaroundFills` (tự thêm **Drum Turnaround Fills** cuối các section chuyển đoạn).
  - **Studio UI & Endpoint (`StudioController.java`, `PianoRollEditor.tsx`, `StepSequencer.tsx`, `midiTransforms.ts`):** Thêm `POST /api/studio/midi-transform`, nút `Humanize`, `Voicing`, `Arp` trong Piano Roll, `+ Fill` & `Swing` trong Step Sequencer, cùng 2 Copilot Tools (**`humanize_track`**, **`transform_midi`** $\rightarrow$ **29 Native Tools**).

---

### Phase 11B — Pro Audio FX Rack & Master Bus FX (`DONE`)
- **Mục tiêu:** Đưa khả năng xử lý động lực học, không gian stereo và độ ấm analog chuẩn phòng thu lên từng kênh mixer và Master Bus, đồng bộ tuyệt đối giữa Web Audio, Python DSP Worker, Java Fallback và AI Copilot.
- **Chức năng chính:**
  - **Per-Track FX Rack (`TrackState.java`, `schemas.py`, `fxHelpers.ts`):** Bổ sung 5 tham số chuẩn hóa hữu hạn trên mỗi track: **`comp_threshold_db`** (`-60..0 dB`), **`comp_ratio`** (`1..20:1`), **`stereo_width`** (`0..200%`), **`sidechain_duck`** (`0..100%` kích hoạt theo năng lượng `drums`), và **`saturation`** Drive (`0..100%`).
  - **Master Bus FX (`MasteringSettings.java`, `MixerMasterStrip.tsx`):** Bổ sung **`master_warmth`** (`0..100%`), **`master_comp_amount`** (Glue Comp `0..100%`), và **`master_stereo_width`** (`50..200%`) chạy trước Master Limiter (`<= -1.0 dBFS`) và Target LUFS (`-9 | -14 | -16`).
  - **Đồng bộ Đa Engine & Copilot Tool #30 (`player.ts`, `exporter.py`, `renderer.py`, `JavaAudioFallbackService.java`, `MixerChannelStrip.tsx`, `CoachLyricistAgent.java`):** Triển khai Web Audio (`WaveShaperNode`, `DynamicsCompressorNode`, `StereoPannerNode`, `channelDuckGains`), Python vectorized NumPy DSP (`apply_soft_saturation`, `compute_compressor_gain`, `apply_stereo_width`, `apply_master_bus_fx`), Java Fallback (`applyTrackFxMono`, `applyMasterFxBus`), nút `FX` (`CMP`, `DRV`, `WID`, `DCK`) trên từng strip và **Tool #30 `set_fx_rack`** (đạt **30 Native Copilot Tools**).

---

### Phase 11C — Collab Sub-Note `midi_delta` Sync & WebRTC P2P Voice Room (`DONE`)
- **Mục tiêu:** Giảm độ trễ đồng bộ khi nhiều producer cùng sửa nốt MIDI trong cùng phòng và tích hợp đàm thoại trực tiếp ngay trong Studio Collab Drawer.
- **Chức năng chính:**
  - **Sub-Note `midi_delta` Sync (`CollabWebSocketHandler.java`, `fxHelpers.ts`, `useStudioCollab.ts`):** Bổ sung frame WebSocket **`midi_delta`** hỗ trợ 3 phép toán **`upsert` | `delete` | `replace`** trên từng track MIDI (bảo vệ bởi lock đồng bộ trên server, gán `revision`, lưu Redis/CloudDB và broadcast chống echo), kết hợp hàm pure `mergeMidiDeltaNotes` phía client.
  - **WebRTC P2P Voice Room (`CollabRoomService.java`, `CollabWebSocketHandler.java`, `useStudioCollab.ts`, `CollabLockChatTab.tsx`):** Thêm `findPeerByClientId` / `sendToClient` và frame **`webrtc_signal`** (`voice_state`, `offer`, `answer`, `ice`) truyền tín hiệu ngang hàng qua `/ws/collab`, kèm giao diện **Voice Room (WebRTC P2P)** cho phép Vào phòng, Bật/Tắt Mic và Rời phòng trực tiếp.

---

### Phase 11D — Account Security, Data Export, S3 Presigned URLs, OAuth2 Readiness & `/api/health` Telemetry (`DONE`)
- **Mục tiêu:** Hoàn thiện các năng lực vận hành SaaS tiêu chuẩn về bảo mật tài khoản, quyền chủ sở hữu dữ liệu cá nhân, truy xuất S3 hiệu năng cao và khả năng quan sát hệ thống.
- **Chức năng chính:**
  - **Đổi mật khẩu & Xuất dữ liệu cá nhân (`AuthController.java`, `CloudDatabaseService.java`, `client.ts`, `SettingsPage.tsx`):** Thêm **`POST /api/auth/change-password`** (xác minh PBKDF2 mật khẩu cũ cho user thường, hỗ trợ user OAuth) và **`GET /api/auth/export-data`** xuất toàn bộ JSON (`user`, `quota`, `projects`, `releases`, `following_ids`) kèm giao diện trên `/settings`.
  - **S3 Presigned URL Helper (`ObjectStorageService.java`):** Triển khai `createPresignedGetUrl(key, expiresSeconds)` chuẩn **AWS SigV4** query-string presigning (khi MinIO/S3 kết nối) và gắn cờ `presigned_urls_supported` vào trạng thái storage.
  - **OAuth2 Readiness & `/api/health` Phase Telemetry (`AppProperties.java`, `AuthController.java`, `HealthController.java`, `LoginPage.tsx`):** Đọc `OAUTH_GOOGLE_CLIENT_ID` & `OAUTH_GITHUB_CLIENT_ID`, trả về `oauth_providers_configured` (`google`, `github`) trên `/api/auth/*` & `/api/health`, hiển thị badge **`OAuth Env Configured (Local Sandbox Fallback)`** vs **`Local Sandbox Mode`** trên `/login`, và báo **`cloud.phase: "11A-11D"`** trong `GET /api/health`.
  - **Tổng kết Kiểm chứng Tự động:** **69 `@Test` across 12 backend classes**, **28 `audio-worker` pytest**, và **10 frontend tests** (`node --test tests/*.test.mjs`).
