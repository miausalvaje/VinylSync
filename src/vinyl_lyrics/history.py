"""Per-user play history and the rules that decide when a song counts as played."""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

from vinyl_lyrics.state.player import TrackState

# A wrong match is usually corrected within seconds: wait before writing it down.
RECORD_AFTER_SECONDS = 30.0
# Last.fm: tracks over 30 s, once half of it or four minutes have been heard.
SCROBBLE_MIN_DURATION = 30.0
SCROBBLE_MAX_SECONDS = 240.0
# The same song with (almost) the same start is the same play, identified again.
SAME_PLAY_SECONDS = 90.0
# The control loop ticks every 0.1 s; a longer gap means it was suspended.
_MAX_TICK_SECONDS = 1.0

PlayEvent = Literal["started", "recorded", "scrobble"]


@dataclass(slots=True)
class LastFmAccount:
    """A connected Last.fm account."""

    username: str
    session_key: str


class HistoryStore:
    """SQLite store for plays and connected Last.fm accounts, keyed by user."""

    def __init__(self, db_path: str | Path) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        with self._connect() as connection:
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS plays (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_key TEXT NOT NULL,
                    played_at REAL NOT NULL,
                    title TEXT NOT NULL,
                    artist TEXT NOT NULL,
                    album TEXT NOT NULL,
                    duration REAL,
                    cover_url TEXT,
                    scrobble TEXT NOT NULL DEFAULT 'none'
                )
                """
            )
            connection.execute(
                "CREATE INDEX IF NOT EXISTS plays_by_user ON plays (user_key, played_at)"
            )
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS lastfm_accounts (
                    user_key TEXT PRIMARY KEY,
                    username TEXT NOT NULL,
                    session_key TEXT NOT NULL
                )
                """
            )

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        connection = sqlite3.connect(self.db_path)
        connection.row_factory = sqlite3.Row
        try:
            with connection:
                yield connection
        finally:
            connection.close()

    def add(self, user_key: str, track: TrackState, played_at: float) -> int:
        """Store a play and return its id."""
        with self._connect() as connection:
            cursor = connection.execute(
                "INSERT INTO plays (user_key, played_at, title, artist, album, duration, cover_url)"
                " VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    user_key,
                    played_at,
                    track.title,
                    track.artist,
                    track.album,
                    track.duration,
                    track.cover_url,
                ),
            )
            return int(cursor.lastrowid or 0)

    def find_same_play(
        self, user_key: str, track: TrackState, played_at: float
    ) -> tuple[int, str] | None:
        """Return (id, scrobble state) of this same play if it was already stored."""
        with self._connect() as connection:
            rows = connection.execute(
                "SELECT id, title, artist, scrobble FROM plays"
                " WHERE user_key = ? AND played_at BETWEEN ? AND ? ORDER BY played_at DESC",
                (user_key, played_at - SAME_PLAY_SECONDS, played_at + SAME_PLAY_SECONDS),
            ).fetchall()
        for row in rows:
            if (
                row["title"].casefold() == track.title.casefold()
                and row["artist"].casefold() == track.artist.casefold()
            ):
                return int(row["id"]), str(row["scrobble"])
        return None

    def list_plays(
        self, user_key: str, limit: int = 50, before_id: int | None = None
    ) -> list[dict[str, Any]]:
        """Return the newest plays first, optionally continuing after ``before_id``."""
        query = (
            "SELECT id, played_at, title, artist, album, duration, cover_url, scrobble"
            " FROM plays WHERE user_key = ?"
        )
        values: list[Any] = [user_key]
        if before_id is not None:
            query += " AND id < ?"
            values.append(before_id)
        query += " ORDER BY id DESC LIMIT ?"
        values.append(limit)
        with self._connect() as connection:
            rows = connection.execute(query, values).fetchall()
        return [
            {
                **{key: row[key] for key in row.keys() if key != "scrobble"},
                "scrobbled": row["scrobble"] == "done",
            }
            for row in rows
        ]

    def delete(self, user_key: str, play_id: int) -> bool:
        """Delete one play of this user."""
        with self._connect() as connection:
            cursor = connection.execute(
                "DELETE FROM plays WHERE user_key = ? AND id = ?", (user_key, play_id)
            )
            return cursor.rowcount > 0

    def clear(self, user_key: str) -> int:
        """Delete every play of this user."""
        with self._connect() as connection:
            return connection.execute("DELETE FROM plays WHERE user_key = ?", (user_key,)).rowcount

    def delete_user(self, user_key: str) -> None:
        """Forget a user, so a new account with the same name starts empty."""
        self.clear(user_key)
        self.set_account(user_key, None)

    def set_scrobble(self, play_ids: list[int], state: str) -> None:
        """Mark plays as ``pending``, ``done`` or ``none``."""
        with self._connect() as connection:
            connection.executemany(
                "UPDATE plays SET scrobble = ? WHERE id = ?", [(state, item) for item in play_ids]
            )

    def pending_scrobbles(self, user_key: str, limit: int = 50) -> list[dict[str, Any]]:
        """Return plays waiting to be sent to Last.fm, oldest first."""
        with self._connect() as connection:
            rows = connection.execute(
                "SELECT id, played_at, title, artist, album, duration FROM plays"
                " WHERE user_key = ? AND scrobble = 'pending' ORDER BY played_at LIMIT ?",
                (user_key, limit),
            ).fetchall()
        return [dict(row) for row in rows]

    def get_account(self, user_key: str) -> LastFmAccount | None:
        """Return the Last.fm account connected by this user."""
        with self._connect() as connection:
            row = connection.execute(
                "SELECT username, session_key FROM lastfm_accounts WHERE user_key = ?", (user_key,)
            ).fetchone()
        return LastFmAccount(row["username"], row["session_key"]) if row else None

    def set_account(self, user_key: str, account: LastFmAccount | None) -> None:
        """Connect or disconnect a Last.fm account."""
        with self._connect() as connection:
            connection.execute("DELETE FROM lastfm_accounts WHERE user_key = ?", (user_key,))
            if account is None:
                # Nothing may be sent later to a different account.
                connection.execute(
                    "UPDATE plays SET scrobble = 'none'"
                    " WHERE user_key = ? AND scrobble = 'pending'",
                    (user_key,),
                )
            else:
                connection.execute(
                    "INSERT INTO lastfm_accounts VALUES (?, ?, ?)",
                    (user_key, account.username, account.session_key),
                )


@dataclass(slots=True)
class _Listen:
    track: TrackState
    started_at: float
    heard: float = 0.0
    play_id: int | None = None
    scrobbled: bool = False


class PlayTracker:
    """Follow the current track and report when it starts, counts and scrobbles."""

    def __init__(self, store: HistoryStore, user_key: str) -> None:
        self.store = store
        self.user_key = user_key
        self._listen: _Listen | None = None
        self._last_tick: float | None = None

    @property
    def play_id(self) -> int | None:
        """Id of the play being followed, once stored."""
        return self._listen.play_id if self._listen else None

    def update(
        self, track: TrackState | None, playing: bool, now: float, wall: float
    ) -> PlayEvent | None:
        """Advance by one tick; ``now`` is monotonic and ``wall`` is epoch time."""
        tick = 0.0 if self._last_tick is None else now - self._last_tick
        self._last_tick = now
        if track is None or not playing:
            return None
        listen = self._listen
        if listen is None or listen.track is not track:
            self._listen = _Listen(track, wall - track.elapsed_seconds(now) / track.playback_rate)
            return "started"
        listen.heard += min(max(0.0, tick), _MAX_TICK_SECONDS)
        if listen.play_id is None:
            if listen.heard < self._record_after(track):
                return None
            same = self.store.find_same_play(self.user_key, track, listen.started_at)
            if same is not None:
                listen.play_id = same[0]
                listen.scrobbled = same[1] != "none"
                return None
            listen.play_id = self.store.add(self.user_key, track, listen.started_at)
            return "recorded"
        if not listen.scrobbled and self._counts_for_scrobble(track, listen.heard):
            listen.scrobbled = True
            return "scrobble"
        return None

    def correct(self, previous: TrackState | None, track: TrackState | None) -> None:
        """Move the play of a wrong match to the track the user picked."""
        listen = self._listen
        if listen is None or track is None or listen.track is not previous or track is previous:
            return
        if listen.play_id is not None:
            self.store.delete(self.user_key, listen.play_id)
        self._listen = _Listen(track, listen.started_at, listen.heard, scrobbled=listen.scrobbled)

    @staticmethod
    def _record_after(track: TrackState) -> float:
        if track.duration:
            return min(RECORD_AFTER_SECONDS, track.duration / 2)
        return RECORD_AFTER_SECONDS

    @staticmethod
    def _counts_for_scrobble(track: TrackState, heard: float) -> bool:
        if track.duration is None:
            return heard >= SCROBBLE_MAX_SECONDS
        if track.duration <= SCROBBLE_MIN_DURATION:
            return False
        return heard >= min(track.duration / 2, SCROBBLE_MAX_SECONDS)


__all__ = ["HistoryStore", "LastFmAccount", "PlayEvent", "PlayTracker"]
