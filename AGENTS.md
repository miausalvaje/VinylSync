# AGENTS.md - VinylSync Development Guide for AI Agents

## Project Overview

**VinylSync** is a local Python service with a static browser frontend that provides synchronized lyrics display for turntable audio. It captures audio from local hardware (soundcards, USB interfaces, WASAPI loopback) or remote browser-based audio capture over WebSockets, performs music recognition (Shazam, ACRCloud, AudD), fetches lyrics from LRCLIB, and displays them in a real-time web UI.

**Tech Stack**: Python 3.11+, FastAPI, uvicorn, httpx, NumPy, sounddevice, shazamio, SQLite

## Architecture Summary

```
Audio Ingestion → ContinuousAudioCapture → SilenceDetector + SpectrumAnalyzer
                                                  ↓
                                          PlaybackSupervisor
                                                  ↓
                                          Recognition Provider (Shazam/ACRCloud/AudD)
                                                  ↓
                                           PlayerState + Lyrics Cache
                                                  ↓
                                          WebSocket Broadcast → Frontend
```

### Key Modules (`src/vinyl_lyrics/`)

| Module | Purpose |
|--------|---------|
| `audio/capture.py` | Continuous audio capture with circular buffer, source switching |
| `audio/processing.py` | FFT spectrum, RMS/peak metrics, silence detection with hysteresis |
| `audio/source.py` | Audio source abstraction (local devices, browser stream) |
| `audio/devices.py` | Device enumeration and resolution |
| `recognition/base.py` | Provider interface and `Track` dataclass |
| `recognition/shazam.py` | ShazamIO integration; reports the position at the sample start and `timeskew` as `playback_rate` |
| `recognition/acrcloud.py` | ACRCloud provider (default fallback after Shazam); Deezer cover lookup by album ID |
| `recognition/audd.py` | AudD provider (stub) |
| `lyrics/cache.py` | SQLite lyrics cache |
| `lyrics/lrclib.py` | LRCLIB API client |
| `lyrics/parser.py` | LRC format parsing |
| `lyrics/multi.py` | Multi-provider lyrics fallback |
| `artwork/resolver.py` | Placeholder module (covers come from Shazam, or Deezer for ACRCloud matches) |
| `state/player.py` | Track clock (position + playback rate), outlier-tolerant position fixes, re-identification timing |
| `state/supervisor.py` | `PlaybackSupervisor` - state machine for playback transitions |
| `history.py` | SQLite play history per user; `PlayTracker` decides when a song is stored (30 s) or scrobbled |
| `lastfm.py` | Optional Last.fm client and per-user `Scrobbler` queue |
| `settings.py` | User settings persistence (JSON) |
| `config.py` | YAML configuration loading |
| `server/api.py` | REST endpoints (health, auth, settings, sources, state, lyrics, track override) |
| `server/ws.py` | WebSocket handlers (state, spectrum, audio streaming) |
| `server/security.py` | Host/origin validation, proxy trust, token auth, rate limiting |
| `server/session.py` | Per-user session management |
| `server/users.py` | User management, invitations, sessions |
| `main.py` | Application runtime, FastAPI factory, control loops |

### Frontend (`web/`)

Static HTML/CSS/JS served by FastAPI. Key JS modules:
- `app.js` - Main application, WebSocket connections, state management
- `visualizer.js` - Canvas-based audio visualization
- `audio-capture.js` / `audio-worklet.js` - Browser audio capture via AudioWorklet
- `lyrics-sync.js` - Synchronized lyrics display (rebuilds the lines only when the lyrics change; state events just move the clock)
- `progress.js` - Read-only track progress bar (elapsed / duration), driven by `playback_elapsed_seconds`
- `playback-clock.js` - Local copy of a server clock field, advancing at `playback_rate` between state events
- `settings.js` - Settings panel logic
- `manual-search.js` - Track correction search dialog
- `fullscreen.js` - Fullscreen (F) and TV mode (T, `body.tv`, `css/tv.css`)
- `i18n.js` - Spanish/English. The English text is the key: use `t()` / `setText()` and `data-i18n`, never plain `textContent` for interface text
- `panels.js` - Side panels (history, settings): one open at a time
- `history.js` / `lastfm.js` - Play history panel and Last.fm connection
- `application.js` - Page installation and the `VinylSyncApp` bridge of the Android app
- `background.js` - Artwork backdrop effects

### Android app (`android/`)

WebView shell in Kotlin without libraries: server address, microphone permission, full screen and self-update from the latest GitHub release. See `android/README.md`.

## Runtime States

| State | Description |
|-------|-------------|
| `no_source` | Waiting for audio source (browser mode, no streamer connected) |
| `listening` | Monitoring audio, no track identified |
| `identifying` | Recognition request in flight |
| `playing` | Track recognized, lyrics displayed, clock running |
| `idle` | Prolonged silence / tonearm lift / failed recognition |

## Configuration

**Primary**: `config.yaml` (local, uncommitted; copied from `config.example.yaml`)
- `audio`: source_id, sample_rate, buffer_seconds, gain_db, silence_enter_dbfs, silence_exit_dbfs
- `recognition`: provider, interval_seconds, min_signal_seconds, track_gap_seconds, break_max_seconds, end_margin_seconds, idle_timeout_seconds, min_sample_seconds
- `lyrics`: lrclib_base_url, user_agent, cache_path
- `server`: host, port, allowed_hosts, trust_proxy, trusted_proxies, allowed_origins
- `ui`: font_size, manual_offset_seconds

**Runtime overrides**: `settings.json` (per-user, persisted, not committed)

**Secrets**: `VINYLSYNC_AUTH_TOKEN` environment variable (never in config)

## Development Workflow

### Setup
```powershell
python -m pip install -e ".[dev]"
pre-commit install
```

### Quality Checks (run before committing)
```powershell
pytest
ruff check .
ruff format --check .
mypy
```

### Formatting
```powershell
ruff format .
```

### Run Server
```powershell
vinylsync
# or
python -m vinyl_lyrics.main
```

## Key Design Patterns

### 1. Supervisor Action Pattern
`PlaybackSupervisor` returns `SupervisorAction` dataclasses (`StartRecognition`, `BroadcastEvent`, `ApplyTrack`) which `ApplicationRuntime._execute_actions()` processes. This decouples decision logic from execution.

### 2. Per-Session Audio Capture Semantics
Each authenticated user receives an isolated `ApplicationRuntime`, including its capture pipeline and player state. The current `/ws/audio` busy/takeover check is scoped to that runtime, not the whole server process. Browser streams and physical-device capture therefore are not globally shared across user sessions. Multiple runtimes may attempt to open the same physical input; whether that works depends on the audio backend/device. Do not assume this is a global single-turntable stream.

### 3. Per-User Sessions
`SessionManager` creates isolated `ApplicationRuntime` instances per authenticated user (keyed by username). Unauthenticated requests use "default" runtime.

### 4. Recognition Scheduling
- Backoff delays: 8s, 16s, 30s after failures
- Periodic re-identification every `interval_seconds` (default 45s) when `playing` and not `locked`
- Minimum sample duration (`min_sample_seconds`, default 5s) before recognition
- Two-sample debouncing for track changes during playback
- Confirmation samples (`PlaybackSupervisor.confirmation_since`) are cut from audio recorded *after* the doubtful match: a new track's position, a position jump and a track-change candidate are each checked this way. A failed confirmation is retried once the backoff ends.

### 5. Lyric Clock
- shazamio fingerprints only the centred 10 s of a longer sample and Shazam reports the position at the start of that slice; `ShazamRecognizer` moves it back to the sample start (12 s window: 1 s). Shazam's `timeskew` is the turntable speed ratio (+0.005 = 0.5 % fast), exposed as `Track.playback_rate`.
- `TrackState` runs at `playback_rate` (median of the reported rates, or estimated from positions when the provider gives none). The state payload sends `playback_rate` so the frontend extrapolates at the same speed.
- `PlayerState.adjust_offset_if_needed`: differences under 0.05 s are noise; up to the tolerance (0.3 s + 0.5 % of the time since the last fix) they are applied (at once up to 0.15 s, halfway above); larger ones are held until a fresh sample confirms them. About one Shazam match in ten lands a beat or two off, so a lone disagreeing match never moves the clock.
- Browser streams: the sample count is the clock. `BrowserStreamSource` anchors it to the earliest frame arrivals; a network stall followed by a backlog changes nothing, only sustained lateness (a suspended tab) is treated as a gap.

### 6. Silence Classification
- `break`: Mid-song silence (remaining > `end_margin_seconds`)
- `boundary`: End-of-track silence (remaining ≤ `end_margin_seconds`)
- `idle`: Silence ≥ `break_max_seconds` (needle lift) or ≥ `idle_timeout_seconds` after boundary
- A `break` that falls in a gap of the synced lyrics is excused until the next sung line is due: `break_max_seconds` counts from there (`TrackState.lyric_line_starts`, set by `ApplicationRuntime._load_lyrics`).

## Testing

Tests in `tests/` use pytest with `pythonpath = ["src"]`. Key test files:
- `test_audio_processing.py` - Spectrum, silence detection
- `test_recognition_*.py` - Provider contracts, gate logic
- `test_supervisor.py` - State machine transitions
- `test_player_state.py` - Track timing, re-identification
- `test_lyrics_cache.py` / `test_lrclib.py` - Lyrics fetching and caching
- `test_browser_stream.py` - WebSocket audio streaming
- `test_server_security.py` - Auth, proxy, origin validation

Run: `pytest` or `pytest tests/test_specific.py -v`

## Common Tasks

### Add a New Recognition Provider
1. Implement `RecognitionProvider` in `recognition/<name>.py`
2. Register in `recognition/__init__.py` `create_recognizer()`
3. Add config section in `config.yaml`
4. Add tests in `tests/test_<name>.py`

### Add a New Lyrics Source
1. Implement `LyricsProvider` protocol in `lyrics/<name>.py`
2. Integrate in `lyrics/multi.py` `MultiProviderLyricsClient`
3. Add config if needed

### Modify Silence/Playback Logic
Edit `state/supervisor.py` `PlaybackSupervisor.handle_silence()` and related handlers. Update tests in `test_supervisor.py`.

### Change Frontend Behavior
Edit files in `web/js/` and `web/css/`. No build step - served directly.

### Add API Endpoint
1. Add route in `server/api.py` or new router
2. Use `_get_request_runtime(request)` for per-user runtime
3. Apply auth via `_get_current_user(request)` where needed

## Security Considerations

- **Never log or commit** `VINYLSYNC_AUTH_TOKEN`, user passwords, session tokens
- `server.trust_proxy` only effective when peer IP in `server.trusted_proxies`
- Token auth: `Authorization: Bearer <token>` (REST) or `vinylsync-auth.<token>` subprotocol / auth message (WS)
- Rate limiting on failed auth attempts per IP
- Input validation via Pydantic models (`server/models.py`)

## Performance Notes

- Spectrum loop runs at ~40 FPS only when clients connected (`spectrum_clients` set); band maxima use one `np.maximum.reduceat` and the payload is rounded to 3 decimals
- Control loop sleeps 100ms when idle, processes 250ms audio windows
- Recognition uses 12-second windows from circular buffer by default (configurable)
- Browser audio resampled in-memory via NumPy to 44.1 kHz
- Lyrics cached in SQLite (`data/lyrics.sqlite3`) keyed by artist/title/duration

## Debugging Tips

- Enable debug logging: `logging.basicConfig(level=logging.DEBUG)` in `main.py`
- Check `/api/health` for auth requirement status
- WebSocket state events: `state`, `track`, `idle`, `identifying`, `capturer`, `source_changed`
- Spectrum WebSocket: `/ws/spectrum` (bands, rms, peak, dbfs)
- Audio WebSocket: `/ws/audio` (binary PCM Int16 frames, JSON handshake)

## File Conventions

- Python: Type hints required, `slots=True` dataclasses, Google-style docstrings
- Ruff: line-length 100, double quotes, target py311
- MyPy: strict mode, disallow untyped defs
- Tests: async with `pytest-asyncio`, fixtures in `conftest.py` (an autouse fixture keeps tests out of the real settings and data directories)
- Commits: Conventional Commits (`feat:`, `fix:`, `docs:`, `refactor:`, etc.)

## Known Limitations / TODO (from CHANGELOG)

- Complete polished frontend
- Complete the AudD provider integration
- Capture latency of the browser (input device + network) is not measured; `manual_offset_seconds` covers it