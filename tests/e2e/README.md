# E2E & Contract Verification (`tests/e2e/`)

Automated integration, security, and contract verification suite for **AI Music Studio (Phase 1–11D)**, aligned with:
- [`docs/SRS.md`](../../docs/SRS.md)
- [`docs/MULTI_AGENT_ARCHITECTURE.md`](../../docs/MULTI_AGENT_ARCHITECTURE.md)
- [`docs/API_AND_UI_SPEC.md`](../../docs/API_AND_UI_SPEC.md)

## What is Covered

### `test_phase1_e2e.py` (10 Tests)
| Test | Contract / Requirement Verified |
| :--- | :--- |
| `test_health_endpoint` | `GET /api/health` returns `200` with service status |
| `test_upload_rejects_unsupported_extension` | `POST /api/audio/upload` rejects non-audio formats (`.txt`) |
| `test_upload_rejects_short_audio_under_3s` | `POST /api/audio/upload` rejects clips shorter than `3.0s` (`FR-INP`) |
| `test_upload_rejects_oversized_file_over_50mb` | `POST /api/audio/upload` rejects files larger than `50 MB` (`FR-INP`) |
| `test_audio_pipeline_denoise_analyze_autotune_presets` | `denoise` -> `analyze` (BPM `40–220`, key/scale, `raw_melody_midi`) -> `autotune` presets (`off`, `natural`, `balanced`, `modern`) |
| `test_job_generate_and_sse_events` | `POST /api/jobs/generate` (`preserve` + `accompaniment`) + `GET /api/jobs/{job_id}/events` SSE stream |
| `test_job_cancel_endpoint` | `POST /api/jobs/{job_id}/cancel` returns `{"status": "cancelled"}` |
| `test_export_wav_respects_master_limiter_minus_1_dbfs` | `POST /api/projects/{id}/export/audio` (`wav` & `mp3`, `apply_mastering=true`) enforces Master Limiter peak `<= -1.0 dBFS` |
| `test_projects_sync_and_pagination` | `PUT /api/projects/{id}/sync` + `GET /api/projects?page=&limit=&search=&genre=` returns `{items, total, page, total_pages}` |
| `test_frontend_backend_api_contract_parity` | Static parity check across `frontend/src/lib/api/client.ts`, Spring Boot `controller/*.java`, `AudioWorkerClient.java`, and `audio-worker/app/main.py` |

### `test_phase2_3_e2e.py` (11 Tests — Full Song, Pro DAW, CRUD, Security, Copilot, Phase 6B/7 & Lifecycle)
- `test_full_song_standard_structure_includes_bridge_and_short_preset`
- `test_studio_auto_trim_vocal_trims_silence_and_updates_clips`
- `test_studio_auto_mix_balances_tracks_and_enables_limiter`
- `test_clip_upload_creates_texture_track_and_validates_format`
- `test_multiclip_trim_fade_export_and_stems`
- `test_piano_roll_note_update_and_midi_export`
- `test_phase2_3_frontend_backend_contract_parity`
- `test_phase4_crud_eq_send_fx_and_delete`
- `test_security_headers_validation_and_dos_guards` (`nosniff`/`DENY`/`no-referrer`, Zip Bomb/path traversal, collision-safe `.aimusic` import, `total_bars > 256` -> `400`)
- `test_end_to_end_full_lifecycle_workflow` (Upload -> Denoise -> Analyze -> AutoTune -> Generate SSE -> Overdub -> Export/Import)
- `test_full_spectrum_copilot_stream_and_audio` (Global `/api/coach/chat` on `/`, SSE `/api/coach/chat/stream`, WAV `/api/coach/chat/audio` DSP telemetry & 20 MB `413` guard + Phase 6B/7 `/api/studio/separate-stems`, `TrackState.automation` sync, `/api/audio/soundfont` + Phase 8 `/api/health` cloud block, `/api/auth/{me,register,logout,login}` JWT revocation `401` check, `/api/projects?scope=public`, `/api/share?search=...`, `/api/projects/{id}/publish`, `/api/share/{slug}`, Phase 9 `/api/studio/{id}/collab/session`, `/api/studio/{id}/comments`, `/api/share/{slug}/like`, `/api/share/{slug}/comments`, Phase 10B `target_lufs=-9.0` publish, `/api/creators`, `/api/share?sort=trending`, Phase 10A `/api/projects/{id}/versions` save/restore/delete, and cascading `DELETE` cleanup)

### Backend, Worker & Frontend Phase 8–11D Suites
- `backend/src/test/java/com/aimusic/studio/CloudPhase8Tests.java` (4 tests): JWT tamper, PBKDF2 hashing & `jti` revocation; `loginLogoutRevokesJwtAndReturnsGuestOnReLogin` (`/api/auth/register` -> `/api/auth/logout` -> `401` replay guard -> Guest fallback -> `/api/auth/login` fresh token); `403` cross-user isolation across `Projects`, `Audio`, `Jobs`, `Studio` even after Redis eviction; CloudDB + ObjectStorage S3 audio auto-rehydration; Remix `owner_id` anti-spoof protection; `scope=public` & `/api/share` search filters; cascading delete cleanup; and daily quota `429` enforcement.
- `backend/src/test/java/com/aimusic/studio/CollabPhase9Tests.java` (3 tests): Spring Boot `RANDOM_PORT` + MockMvc + `StandardWebSocketClient` verifying `/ws/collab` multi-peer snapshot & presence, >16 KB `state_sync` WebSocket frame transmission (`2 MB` Tomcat buffer), invite `room_code` enforcement, `bar_comment_event` broadcast, `/api/share/{slug}/like` toggle, chronological `timestamp_sec` Showcase comments, `403` delete guard, and cascade project cleanup.
- `backend/src/test/java/com/aimusic/studio/CreatorFollowAndLufsTests.java` (1 test): Guest `401` profile guard, authenticated `PATCH /api/creators/me`, `-9`/`-16` LUFS Publish & Export overrides, self-follow `400` guard, `/api/creators/{id}/follow`, Following Feed (`scope=following`), Trending Showcase sorting (`sort=trending`), and `/api/creators` leaderboard.
- `backend/src/test/java/com/aimusic/studio/Phase10ACheckpointAndCollabLockTests.java` (1 test): Named Project Version Checkpoints (`/api/projects/{id}/versions`), snapshot restore + live WS `state_sync`, Per-Track soft locking (`track_lock`) conflict guard & auto-release on disconnect, live WS `room_chat`, `remixed_from` lineage on `/api/share/{slug}`, and `403` / cascade cleanup.
- `backend/src/test/java/com/aimusic/studio/Phase11FxCollabCloudTests.java`: Phase 11B Pro FX Rack DSP & limiter, Phase 11C `midi_delta` & `webrtc_signal` collab tests, Phase 11D account security/export/health/presigned URL tests, and P0 security/validation regression checks.
- `audio-worker/tests/test_worker.py` & `audio-worker/tests/test_phase11_fx.py`: Lossless FLAC (`fLaC` header) export with `-1.0 dBFS` limiter, ID3/Vorbis tag fields, and Phase 11B Pro Audio FX DSP verification.
- `frontend/tests/*.test.mjs` (`midi_transforms.test.mjs`, `phase11_helpers.test.mjs`, `r3_helpers.test.mjs`): Node unit tests (`node --test tests/*.test.mjs`) for MIDI transforms, FX/collab helpers, and R3 draft/ownership/release helpers.
- `tests/e2e/specs/` (`smoke.spec.ts`, `r1_r2_r3_full.spec.ts`): Playwright end-to-end browser specs for desktop/mobile smoke and R1–R3 vocal/Gemini workflows.

## Running the Suite

### 1. Component Test Suites (No Running Server Required)

```bash
# Spring Boot Backend (MockMvc, Multi-Agent QA loop/fallback, Audio fallback & Master Limiter)
cd backend && mvn test

# Python Audio Worker (inside Docker image)
docker build -t ai-music-audio-worker-test ./audio-worker
docker run --rm ai-music-audio-worker-test pytest -v tests/test_worker.py

# React Vite Frontend (TypeScript, Unit Tests & Production Bundle)
cd frontend && npm install && npx tsc --noEmit && node --test tests/*.test.mjs && npm run build

# Playwright Browser E2E Specs (against running frontend + backend)
npx playwright test tests/e2e/specs/smoke.spec.ts tests/e2e/specs/r1_r2_r3_full.spec.ts

# Static Contract Parity Test via audio-worker container
docker run --rm -v "${PWD}:/workspace" ai-music-audio-worker-test pytest /workspace/tests/e2e/test_phase1_e2e.py -k test_frontend_backend_api_contract_parity -v
```

### 2. Live E2E Against a Running Stack (`music` Compose + Backend `:8000`)

```bash
docker compose -p music up -d redis audio-worker
# Start Spring Boot backend on :8000 (or run ./start-dev.ps1 on Windows)
E2E_BASE_URL=http://localhost:8000 pytest tests/e2e/test_phase1_e2e.py tests/e2e/test_phase2_3_e2e.py -v
```
