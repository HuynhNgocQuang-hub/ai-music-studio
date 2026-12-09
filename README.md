# AI Music Studio (Hybrid Multi-Agent)

Hệ thống sáng tác, chỉnh cao độ (**Auto-Tune**) và phối khí âm nhạc (**Hum-to-Music**) sử dụng kiến trúc **Multi-Agent (Hybrid LLM + DSP)** kết hợp giữa **MIDI (Piano Roll)** và **Audio Clips (DAW-lite)**.

## Tài liệu Đặc tả & Kiến trúc

- [PHASES_OVERVIEW.md](./docs/PHASES_OVERVIEW.md) — **Tổng hợp Toàn bộ Các Phase Phát triển (Phase 1–11D)** — bảng tổng hợp, sơ đồ tiến hóa kiến trúc và chi tiết từng giai đoạn.
- [REQUIREMENTS.md](./docs/REQUIREMENTS.md) — **Tài liệu Yêu cầu Hệ thống & Nghiệp vụ** (Phạm vi In/Out-of-Scope, User Stories, Ma trận truy vết `BR-01`..`BR-15` -> Code -> Test).
- [DESIGN_SPEC.md](./docs/DESIGN_SPEC.md) — **Tài liệu Thiết kế Kiến trúc & UI/UX** (Sơ đồ 4 tầng, Sequence TTL Recovery, ER `ProjectState`, FL Playlist Clip Tokens, Pro FX Rack & Security Architecture).
- [SRS.md](./docs/SRS.md) — Đặc tả yêu cầu chức năng chi tiết (`FR-INP`, `FR-ANA`, `FR-AUTOTUNE`, `FR-HUM`, `FR-LYRIC`, `FR-STUDIO`), ràng buộc và tiêu chí nghiệm thu.
- [MULTI_AGENT_ARCHITECTURE.md](./docs/MULTI_AGENT_ARCHITECTURE.md) — Kiến trúc 6 Agent, Dual LLM (**Gemini `gemini-3.8-flash` + OpenAI**), lưu trữ nhẹ đĩa (`IndexedDB` + `Redis` + PostgreSQL/H2 + MinIO S3), WebSocket Collab/Locks/`midi_delta`/`webrtc_signal`, Checkpoints, Social Creators và lộ trình Phase 1–11D.
- [API_AND_UI_SPEC.md](./docs/API_AND_UI_SPEC.md) — Kiến trúc điều hướng (`/`, `/create`, `/studio/:id`, `/library`, `/share`, `/share/:slug`, `/creators`, `/creators/:id`, `/settings`, `/login`, `/register`), API Contract (**Spring Boot** + SSE + WebSocket `/ws/collab` + nội bộ `audio-worker`) và cấu trúc `.aimusic`.
- [PHASE1_TEAM_PLAN.md](./docs/PHASE1_TEAM_PLAN.md) — Kế hoạch phân chia vai trò Multi-Agent thực hiện Phase 1 (MVP) trên kiến trúc Option B.
- [TASK_BOARD.md](./docs/TASK_BOARD.md) — Bảng theo dõi tiến độ, kiểm lỗi chéo và bằng chứng kiểm thử Phase 1–11D.

## Kiến trúc Hệ thống (Option B — Hybrid SaaS)

- **Frontend (`frontend/`):** React 19 + Vite + TypeScript + Tailwind CSS + `react-router-dom` + Web Audio API + WebMIDI + `IndexedDB` (chạy bằng **Node.js v24** trên cổng `3000`, proxy `/api` $\rightarrow$ `http://localhost:8000`).
- **Core Backend & Multi-Agent Orchestrator (`backend/`):** **Java 21 + Spring Boot 3.x** (Maven, cổng `8000`) — xử lý toàn bộ `/api/*` REST & SSE (`SseEmitter`, timeout **120s** mỗi bước job), **Hybrid Guest + HS256 JWT Auth** (`change-password`, `export-data`, OAuth2 readiness), **Daily Quota Rate-Limiter (`429`)**, `Spring Data Redis` kèm In-Memory TTL fallback (**Undo 50 bước**), **PostgreSQL + H2 Local Fallback** (`CloudDatabaseService`), **MinIO S3 (AWS SigV4 + Presigned URL helper) + Local Fallback** (`ObjectStorageService`), Dual LLM Adapter (`Gemini` + `OpenAI` + Mock fallback), điều phối 6 Agent + **30 Native Copilot Tools**, xuất/nhập `.mid` & `.aimusic`, Public Demo Share `/api/share/*`, cùng pure-Java Audio Fallback (`WAV`, `MP3`, `FLAC`, `ID3` tags, Pro FX Rack) khi không chạy Docker worker.
- **Audio DSP Microservice (`audio-worker/`):** Slim **Python FastAPI** trong **Docker** (cổng `8001`) — xử lý DSP chuyên sâu (`noisereduce`, `librosa`, `pedalboard`, `FluidSynth` + `FluidR3_GM.sf2` / Custom `.sf2`, `FFmpeg`, `mido`) cho Denoise, Pitch/BPM/Key Analysis, Auto-Tune, Stem Separation (Vocal/Beat), Pro FX Rack & Master FX Bus, Render MIDI $\rightarrow$ Audio, Master Limiter ($\le -1.0\text{ dBFS}$, Target LUFS `-9 | -14 | -16`) và Export (`WAV`, `MP3` ID3, `FLAC`, `Stems`).
- **Cloud Data, Storage & HTTPS Edge (`docker-compose.yml`):** `redis:7-alpine` (`:16379`), `postgres:16-alpine` (`:15432`), `minio/minio` (`:19000`/`:19001`), và `caddy:2-alpine` HTTPS Reverse Proxy (`:8443` via `infra/Caddyfile`).
- **LLM Providers:** Google Gemini API + OpenAI API (qua Adapter thống nhất trong Spring Boot).

## Cấu trúc Thư mục

```text
ai-music-studio/
├── frontend/          # React 19 + Vite + TypeScript + Tailwind CSS (port 3000)
├── backend/           # Java 21 + Spring Boot 3.x Core API & Multi-Agent (port 8000)
├── audio-worker/      # Python FastAPI Audio DSP Microservice (port 8001, Docker)
├── docs/              # Tài liệu SRS, Kiến trúc, API/UI Spec, Team Plan, Task Board
├── tests/e2e/         # Bộ kiểm thử tích hợp & đối chiếu contract (Pytest + Playwright)
├── infra/             # Caddyfile HTTPS/WS Reverse Proxy
├── docker-compose.yml # 6 core services (redis, postgres, minio, audio-worker, backend, caddy) + frontend (--profile full) = 7 services
└── .env.example       # Biến môi trường mẫu (Gemini/OpenAI keys, Redis, Worker URL)
```

## Hướng dẫn Chạy Dự án

### 1. Cấu hình Biến môi trường
Sao chép `.env.example` thành `.env` ở thư mục gốc và điền key (có thể bỏ trống để chạy ở chế độ Mock LLM khi test):
```bash
cp .env.example .env
```
> **Lưu ý cổng & LLM:** Mặc định `.env` cấu hình `REDIS_HOST_PORT=16379`, `REDIS_URL=redis://127.0.0.1:16379/0` và `GEMINI_MODEL=gemini-3.8-flash` (tự fallback từ `gemini-2.5-flash` nếu gặp HTTP 404). Hỗ trợ cả Gemini API Key dạng mới (`AQ...`) và `AIza...` (gửi qua header `x-goog-api-key`).

### 2. Khởi chạy Nhanh Toàn Stack trên Windows (Khuyên dùng)
```powershell
./start-dev.ps1
```
Script tự động nạp `.env`, khởi động đúng 1 nhóm Docker Compose **`music`** (`ai-music-redis` trên `:16379` + `ai-music-audio-worker` trên `:8001`), build/chạy **Spring Boot Backend** (`:8000`) và mở **React + Vite Frontend** (`:3000`).

### 3. Hoặc Chạy Toàn bộ bằng Docker Compose (`music`)
```bash
# Chạy 6 services cốt lõi (redis, postgres, minio, audio-worker, backend, caddy; 7 services với --profile full)
docker compose -p music up --build -d

# Hoặc chạy toàn bộ 7 containers bao gồm Frontend Nginx Production (cổng :3001 & Caddy :8443)
docker compose -p music --profile full up --build -d
```
- `frontend` (Nginx Production, `--profile full`): `http://localhost:3001`
- `caddy` (HTTPS/WS Reverse Proxy): `https://localhost:8443` (HTTP `:8080`)
- `backend` (Spring Boot): `http://localhost:8000`
- `audio-worker` (Python FastAPI DSP): `http://localhost:8001`
- `postgres`: `127.0.0.1:${POSTGRES_HOST_PORT:-15432}`
- `minio`: `127.0.0.1:${MINIO_API_PORT:-19000}` (Console `:19001`)
- `redis`: `127.0.0.1:${REDIS_HOST_PORT:-16379}` (mặc định `.env` và Compose là `16379`)

*(Tùy chọn chạy Backend Java trực tiếp trên máy khi đã cài Java 21 & Maven 3.9+):*
```bash
cd backend
mvn spring-boot:run
```
> Khi `audio-worker` chưa chạy, Spring Boot tự động kích hoạt `JavaAudioFallbackService` cho các luồng WAV/MIDI/3-Band EQ/Send FX/Limiter cơ bản.

### 4. Chạy Frontend (React + Vite)
Yêu cầu **Node.js v24+**:
```bash
cd frontend
npm install
npm run dev
```
Mở trình duyệt tại `http://localhost:3000` (mọi request `/api/*` được `vite.config.ts` proxy sang `http://localhost:8000`).

## Tính năng Nổi bật (Pro DAW & Hybrid Cloud Multi-Agent — Phase 1–11D)
- **Pro DAW Workstation & Khung Clip FL Studio 12 (`/studio/:id`):** Top Transport cố định (`Play/Pause/Stop/Rec`, `Loop`, `Metronome`, `BPM`, `Key/Scale/Time Signature 4/4|3/4|6/8`, **Undo/Redo 50 bước**, **Named Checkpoints `Versions`**, **Bảng phím tắt `?`**, `Select/Split/Snap`, **`Quick | Pro DAW`**, **`Collab` WebSocket**, **`Publish` Demo**), Playlist chuẩn FL Studio (**Audio Waveform** polygon đối xứng, **Multi-Param Automation Envelope `DYN | VOL | PAN | FILT | REVERB`** phát qua Web Audio `linearRampToValueAtTime`, **MIDI Pattern** chia theo Section + biến thể `#2`, hỗ trợ tới `256` bars / Prompt-to-Beat `extended` `60` bars / 10 sections), **R1–R3 Gemini Vocal Booth** (`VocalSongwritingPanel.tsx`, bù trễ mic, `/api/studio/synthesize-vocal` qua Gemini TTS/Interactions), và Bottom Dock (`Step Sequencer` + `+ Fill` / `Swing`, `Piano Roll + Hardware WebMIDI` + `Humanize` / `Voicing` / `Arp` theo **Phase 11A `MidiHumanizer`**, `Console Mixer` hỗ trợ **3-Band EQ & FX Send trên mọi track** + **Phase 11B Pro Audio FX Rack (`Comp`, `Width`, `Duck`, `Drive`) & Master `Warmth / Width / Glue`** + **Target LUFS `-9 | -14 | -16`**, `Auto-Tune DSP + Visual Pitch Curve Editor`, `Lyrics & Karaoke`).
- **Global Mini-Player, Mobile Nav, ErrorBoundary & 404 (`GlobalMiniPlayer.tsx`):** Nghe thử tức thì trên từng thẻ bài Showcase (`/share`) & hồ sơ Producer (`/creators/:id`) và phát nhạc nền liên tục xuyên trang kèm điều khiển `Prev / Play-Pause / Next / Seek / Volume` (tự tạm dừng khi DAW transport phát), thanh điều hướng di động `< 640px`, cập nhật `document.title` theo trang/bài hát, **`ErrorBoundary`** phục hồi lỗi & trang **`404 Not Found`** (`NotFoundPage.tsx`).
- **Realtime Studio Collaboration, Sub-Note `midi_delta` & Voice Room WebRTC (`Phase 9, 10A & 11C`):** WebSocket `/ws/collab` (`2 MB` buffer, Vite `/ws` proxy, Caddy `/ws/*`) xác thực JWT + link mời `?collab=col_...`, đồng bộ live `ProjectState` (`state_sync`), **Phase 11C đồng bộ sub-note `midi_delta`** (`upsert`/`delete`/`replace` chống echo) & **Voice Room WebRTC P2P** (`webrtc_signal`: `voice_state`, `offer`, `answer`, `ice` kèm điều khiển Mic/Mute/Leave), **`Cue Bar`**, **Ghi chú theo Ô nhịp** (`Pinned Bar Notes`), **Khóa mềm từng track (`track_lock`, tự mở khóa khi rớt WS)**, **Live Room Chat** (`chat_history` 50 tin), và **Checkpoints CloudDB** (`Save / Restore / Delete`).
- **AI Music Copilot v2 Toàn cục & Toàn năng (`AiCoachChatDrawer.tsx`):** Hoạt động xuyên suốt các trang với **4 chế độ (`Producer` | `Hòa âm` | `Viết lời` | `Mix / Tune`)**, **Multi-Turn Tool Conversation**, **Mini-RAG `DawPlaybook` (10 chủ đề)**, **`CoachAudioInspector` & `CoachMusicAdvisor`**, **Markdown Rich UI + `/` Slash Menu 12 lệnh**, **SSE Token Streaming** (`/api/coach/chat/stream`), **Multimodal Audio/Voice** (`/api/coach/chat/audio` `<= 20 MB`, `Gửi kèm Vocal`, Mic WAV/Web Speech), **A/B Nghe thử hợp âm**, **30 Native Tool Actions** (gồm **Phase 11A `humanize_track` / `transform_midi`** và **Phase 11B tool #30 `set_fx_rack`**), **Kiểm tra & Đề xuất tổng thể**, **Áp dụng tất cả**, **Hoàn tác 1 chạm**, và lưu lịch sử qua `IndexedDB chat_threads`.
- **Stem Separation, Pro Audio FX Rack, `FluidR3_GM.sf2`, FLAC & ID3 Master Export:** Tách stem **Vocal + Beat** (`POST /api/studio/separate-stems`), dùng SoundFont mặc định **`FluidR3_GM.sf2`** hoặc nạp **Custom `.sf2` SoundFont** tùy chọn (`<= 50 MB`, kiểm tra `RIFF/sfbk`), Auto-Tune **Formant Cepstral + Visual Pitch Curve Editor**, **3-Band EQ (`low_db`, `mid_db`, `high_db`)**, **Vocal Carve 2.2 kHz**, **Send FX Bus**, và **Phase 11B Pro FX Rack** (Channel Compressor, Stereo Width M/S, Sidechain Ducking theo Drums, Saturation Drive + Master Warmth/Width/Glue) — xuất `WAV`, `MP3 (320k / 192k + ID3 tags)`, **`FLAC Lossless`**, `Stems`, `.mid` và `.aimusic` với Master Limiter (`<= -1.0 dBFS`) và tùy chọn **Target LUFS (`-9 | -14 | -16`)**.
- **Hybrid Multi-User Cloud SaaS, Account Security, OAuth2 Readiness & Showcase (`Phase 8–10 & 11D`):** Hỗ trợ **Guest** hoặc **JWT** (`/login`, `/register`, `POST /api/auth/logout` thu hồi `jti`), **Phase 11D** bổ sung **`POST /api/auth/change-password`**, **`GET /api/auth/export-data`** (tải JSON hồ sơ/project/release/following trên `/settings`), **OAuth2 readiness** (`OAUTH_GOOGLE_CLIENT_ID` / `OAUTH_GITHUB_CLIENT_ID` hiển thị `OAuth Env Configured (Local Sandbox Fallback)` vs `Local Sandbox Mode`), **S3 Presigned URL helper** (`ObjectStorageService.createPresignedGetUrl`) và **telemetry `/api/health`** (`cloud.phase: "11A-11D"`, `presigned_urls_supported`, `oauth_providers_configured`); phân quyền `CloudProjectAccessService` `403` + **PostgreSQL / H2 Fallback** + **MinIO S3 / Local Fallback**, **Daily Quota Progress (`429`)** trên `/settings`, trang cá nhân Producer **`/creators` & `/creators/:id`**, Showcase **`/share` & `/share/:slug`** (**Trending Sort**, **Feed Đang theo dõi**, Top Producers spotlight, **Thích**, **Bình luận mốc thời gian**, **Thu hồi Publish**, **Remix trong Studio** kèm huy hiệu nguồn gốc **`Remix từ ...`**), và **Caddy HTTPS + WS Reverse Proxy** (`:8443`).
- **Bảo mật, Timeout 120s & 20-Agent Hardening (`Phase 5 & Hardening`):** Bind Docker ports về `127.0.0.1`, `CorsConfig` + `SecurityHeadersFilter`, redact key trong `LlmAdapter`, giới hạn upload (`55MB` Servlet / `50MB` audio / `20MB` coach audio / `413` trên worker), chống Zip Bomb + collision-safe import (`.aimusic` backend endpoint mặc định `overwrite=true`, FE client truyền `overwrite=false`), từ chối `total_bars > 256` (`HTTP 400`), timeout mỗi bước Multi-Agent **`120s`** kèm `JobBudget` fast-fail & 45s model cooldown, bảo vệ OOM preview 60-bar, và **Auto-Rehydrate audio từ `IndexedDB` / `CloudDB` / `S3`**.
- **Session Vault (`/library`) & Settings (`/settings`):** Tìm kiếm, lọc **Workspace Scope (`Tất cả | Của tôi | Công khai`)**, phân trang, badge **Cloud / Public**, nút **Ẩn Share**, xóa 2 bước nội tuyến (tự dọn release công khai), cấu hình Dual LLM, upload `.sf2` SoundFont, **Đổi mật khẩu & Xuất dữ liệu JSON**, thanh tiến độ Cloud Quota, kiểm tra trạng thái Cloud DB/S3/Phase Telemetry & nút **Test API Key**.

## Kiểm tra & Build (Verification)

```bash
# Kiểm tra cấu hình Docker Compose nhóm music (gồm cả profile full với frontend Nginx)
docker compose -p music --profile full config -q

# Chạy toàn bộ unit, MockMvc, security, Auth/Export/OAuth2, WebSocket Collab (midi_delta/webrtc_signal), MIDI Humanizer & Checkpoints tests cho Backend
cd backend && mvn -B package

# Chạy unit & DSP/FX/DoS/Stems/SoundFont tests cho Python Audio DSP Worker trong Docker
docker run --rm -v "${PWD}/audio-worker:/app" music-audio-worker pytest -q

# Kiểm tra TypeScript, unit helpers (Phase 11A-11C + R3) & build production cho React Vite Frontend
cd frontend && npx tsc --noEmit && node --test tests/*.test.mjs && npm run build

# Chạy kiểm tra đối chiếu contract FE <-> BE + Live Full-Stack E2E (Redis :16379 + audio-worker :8001 + Backend :8000)
docker run --rm --add-host=host.docker.internal:host-gateway -v "${PWD}:/workspace" -w /workspace -e "E2E_BASE_URL=http://host.docker.internal:8000" music-audio-worker pytest -v tests/e2e/test_phase1_e2e.py tests/e2e/test_phase2_3_e2e.py
```
