"""Play history, scrobble rules and their API."""

from pathlib import Path
from urllib.parse import parse_qs

import httpx
import pytest
from fastapi.testclient import TestClient

from vinyl_lyrics.history import HistoryStore, LastFmAccount, PlayTracker
from vinyl_lyrics.lastfm import LastFmClient, Scrobbler
from vinyl_lyrics.main import create_app
from vinyl_lyrics.server.models import TrackOverride
from vinyl_lyrics.state.player import TrackState

WALL = 1_800_000_000.0


def make_track(title: str = "Song", duration: float | None = 200.0, at: float = 0.0) -> TrackState:
    return TrackState(title, "Artist", "Album", duration, started_at_monotonic=at)


def play(tracker: PlayTracker, track: TrackState, start: float, end: float) -> list[str]:
    """Tick every 0.5 s; the wall clock runs along with the monotonic one."""
    events = []
    now = start
    while now <= end:
        event = tracker.update(track, True, now, WALL + now)
        if event:
            events.append(event)
        now += 0.5
    return events


@pytest.fixture
def store(tmp_path: Path) -> HistoryStore:
    return HistoryStore(tmp_path / "history.sqlite3")


def test_song_counts_after_thirty_seconds_and_scrobbles_at_half(store: HistoryStore) -> None:
    tracker = PlayTracker(store, "ana")
    track = make_track()
    assert play(tracker, track, 10, 39) == ["started"]
    assert store.list_plays("ana") == []
    assert play(tracker, track, 39.5, 109) == ["recorded"]
    assert play(tracker, track, 109.5, 200) == ["scrobble"]
    plays = store.list_plays("ana")
    assert [item["title"] for item in plays] == ["Song"]
    # Identified ten seconds in: the play dates from the start of the song.
    assert plays[0]["played_at"] == pytest.approx(WALL)


def test_wrong_match_and_silence_do_not_count(store: HistoryStore) -> None:
    tracker = PlayTracker(store, "ana")
    play(tracker, make_track("Wrong"), 0, 20)
    track = make_track("Right", at=20)
    play(tracker, track, 20, 40)
    for now in range(41, 200):
        assert tracker.update(track, False, now, WALL + now) is None
    # A suspended loop is not time heard either.
    assert tracker.update(track, True, 500, WALL + 500) is None
    assert store.list_plays("ana") == []


def test_same_play_identified_again_is_stored_once(store: HistoryStore) -> None:
    tracker = PlayTracker(store, "ana")
    play(tracker, make_track(), 0, 60)
    play(tracker, make_track(), 65, 120)
    assert len(store.list_plays("ana")) == 1
    play(tracker, make_track(at=300), 300, 340)
    assert len(store.list_plays("ana")) == 2


def test_manual_correction_replaces_the_stored_song(store: HistoryStore) -> None:
    tracker = PlayTracker(store, "ana")
    wrong, right = make_track("Wrong"), make_track("Right", at=60)
    play(tracker, wrong, 0, 60)
    tracker.correct(wrong, right)
    play(tracker, right, 60.5, 62)
    plays = store.list_plays("ana")
    assert [item["title"] for item in plays] == ["Right"]
    assert plays[0]["played_at"] == pytest.approx(WALL)


@pytest.mark.parametrize(
    ("duration", "heard", "expected"),
    [(29.0, 29.0, False), (600.0, 239.0, False), (600.0, 240.0, True), (None, 200.0, False)],
)
def test_scrobble_rule(duration: float | None, heard: float, expected: bool) -> None:
    assert PlayTracker._counts_for_scrobble(make_track(duration=duration), heard) is expected


def test_users_are_isolated_and_paged(store: HistoryStore) -> None:
    ids = [store.add("ana", make_track(str(n)), WALL + n) for n in range(5)]
    other = store.add("leo", make_track("leo"), WALL)
    assert [item["title"] for item in store.list_plays("ana", 2)] == ["4", "3"]
    assert [item["title"] for item in store.list_plays("ana", 2, ids[3])] == ["2", "1"]
    assert store.delete("ana", other) is False
    store.delete_user("ana")
    assert store.list_plays("ana") == []
    assert len(store.list_plays("leo")) == 1


class FakeLastFm:
    """Record calls and answer with the next queued reply."""

    def __init__(self, *replies: dict[str, object] | Exception) -> None:
        self.replies = list(replies)
        self.calls: list[dict[str, str]] = []

    def client(self) -> LastFmClient:
        def handle(request: httpx.Request) -> httpx.Response:
            self.calls.append({k: v[0] for k, v in parse_qs(request.content.decode()).items()})
            reply = self.replies.pop(0)
            if isinstance(reply, Exception):
                raise reply
            return httpx.Response(200, json=reply)

        return LastFmClient("key", "secret", httpx.MockTransport(handle))


def test_signature_follows_the_lastfm_recipe() -> None:
    client = LastFmClient("xxxxxxxx", "mysecret")
    # md5("api_keyxxxxxxxxmethodauth.getSessiontokenyyyyyymysecret")
    params = {"token": "yyyyyy", "method": "auth.getSession", "api_key": "xxxxxxxx"}
    import hashlib

    text = "api_keyxxxxxxxxmethodauth.getSessiontokenyyyyyymysecret"
    assert client.sign(params) == hashlib.md5(text.encode()).hexdigest()


async def test_failed_scrobbles_wait_for_the_next_one(store: HistoryStore) -> None:
    fake = FakeLastFm(httpx.ConnectError("down"), {"scrobbles": {}})
    store.set_account("ana", LastFmAccount("ana_fm", "session"))
    scrobbler = Scrobbler(store, fake.client(), "ana")
    first, second = (store.add("ana", make_track(str(n)), WALL + n) for n in range(2))
    await scrobbler.scrobble(first)
    assert [item["scrobbled"] for item in store.list_plays("ana")] == [False, False]
    await scrobbler.scrobble(second)
    assert [item["scrobbled"] for item in store.list_plays("ana")] == [True, True]
    assert fake.calls[1]["track[0]"] == "0"
    assert fake.calls[1]["timestamp[1]"] == str(int(WALL) + 1)


async def test_revoked_session_disconnects_and_nothing_is_sent_without_account(
    store: HistoryStore,
) -> None:
    fake = FakeLastFm({"error": 9, "message": "Invalid session key"})
    scrobbler = Scrobbler(store, fake.client(), "ana")
    play_id = store.add("ana", make_track(), WALL)
    await scrobbler.scrobble(play_id)
    assert fake.calls == []
    store.set_account("ana", LastFmAccount("ana_fm", "session"))
    await scrobbler.scrobble(play_id)
    assert scrobbler.account is None
    assert store.pending_scrobbles("ana") == []


def test_history_and_lastfm_api(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("VINYLSYNC_LASTFM_API_KEY", raising=False)
    app = create_app({"server": {}, "audio": {"source_id": "browser"}})
    runtime = app.state.runtime
    play_id = runtime.history.add("default", make_track(), WALL)
    with TestClient(app, base_url="http://localhost:8000") as client:
        assert client.get("/api/history").json()[0]["title"] == "Song"
        assert client.delete(f"/api/history/{play_id}").json() == {"deleted": True}
        assert client.delete(f"/api/history/{play_id}").status_code == 404
        assert client.get("/api/lastfm").json() == {"configured": False, "username": None}
        assert client.post("/api/lastfm/connect").status_code == 409

        fake = FakeLastFm(
            {"token": "tok"},
            {"error": 14, "message": "Unauthorized token"},
            {"session": {"name": "ana_fm", "key": "session"}},
        )
        runtime.scrobbler.client = fake.client()
        assert "token=tok" in client.post("/api/lastfm/connect").json()["url"]
        assert client.post("/api/lastfm/complete").status_code == 400
        done = client.post("/api/lastfm/complete").json()
        assert done == {"configured": True, "username": "ana_fm"}
        assert "session" not in client.get("/api/lastfm").text
        assert client.delete("/api/lastfm").json()["username"] is None


async def test_runtime_records_and_corrects_the_current_song() -> None:
    app = create_app({"server": {}, "audio": {"source_id": "browser"}})
    runtime = app.state.runtime
    runtime.player.set_track("Wrong", "Artist", duration=200.0)
    runtime.status = "playing"
    await runtime._update_history()
    runtime.play_tracker._listen.heard = 31.0
    await runtime._update_history()
    assert [item["title"] for item in runtime.history.list_plays("default")] == ["Wrong"]
    await runtime.override_track(TrackOverride(title="Right", artist="Artist"))
    await runtime._update_history()
    assert [item["title"] for item in runtime.history.list_plays("default")] == ["Right"]
