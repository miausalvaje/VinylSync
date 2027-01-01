"""Optional Last.fm scrobbling (https://www.last.fm/api)."""

from __future__ import annotations

import hashlib
import logging
import os
from typing import Any
from urllib.parse import urlencode

import httpx

from vinyl_lyrics.history import HistoryStore, LastFmAccount
from vinyl_lyrics.state.player import TrackState

logger = logging.getLogger(__name__)

API_URL = "https://ws.audioscrobbler.com/2.0/"
AUTH_URL = "https://www.last.fm/api/auth/"
_INVALID_SESSION = 9
# Service offline, temporary error, rate limit: the plays stay queued.
_RETRY_CODES = {8, 11, 16, 29}


class LastFmError(Exception):
    """Last.fm rejected a request."""

    def __init__(self, code: int, message: str) -> None:
        super().__init__(message)
        self.code = code


class LastFmClient:
    """Minimal signed client for the Last.fm API."""

    def __init__(
        self, api_key: str, secret: str, transport: httpx.AsyncBaseTransport | None = None
    ) -> None:
        self.api_key = api_key
        self._secret = secret
        self._transport = transport

    @classmethod
    def from_env(cls) -> LastFmClient | None:
        """Build a client from the environment, or None when it is not configured."""
        api_key = os.getenv("VINYLSYNC_LASTFM_API_KEY", "").strip()
        secret = os.getenv("VINYLSYNC_LASTFM_API_SECRET", "").strip()
        return cls(api_key, secret) if api_key and secret else None

    def sign(self, params: dict[str, str]) -> str:
        """Return the api_sig of a request."""
        text = "".join(f"{key}{params[key]}" for key in sorted(params)) + self._secret
        # Last.fm defines its signature as MD5.
        return hashlib.md5(text.encode("utf-8"), usedforsecurity=False).hexdigest()

    async def call(self, method: str, **params: str) -> dict[str, Any]:
        """Call a signed API method."""
        data = {"method": method, "api_key": self.api_key, **params}
        data["api_sig"] = self.sign(data)
        data["format"] = "json"
        async with httpx.AsyncClient(timeout=10.0, transport=self._transport) as client:
            response = await client.post(API_URL, data=data)
        try:
            payload = response.json()
        except ValueError as error:
            raise LastFmError(11, f"HTTP {response.status_code}") from error
        if not isinstance(payload, dict):
            raise LastFmError(11, "Unexpected response")
        if "error" in payload:
            raise LastFmError(int(payload["error"]), str(payload.get("message", "")))
        return payload

    async def start_login(self) -> tuple[str, str]:
        """Return (token, URL the user has to open to approve it)."""
        token = str((await self.call("auth.getToken"))["token"])
        return token, f"{AUTH_URL}?{urlencode({'api_key': self.api_key, 'token': token})}"

    async def finish_login(self, token: str) -> LastFmAccount:
        """Exchange an approved token for a session."""
        session = (await self.call("auth.getSession", token=token))["session"]
        return LastFmAccount(str(session["name"]), str(session["key"]))


def _track_params(
    artist: str, title: str, album: str, duration: float | None, suffix: str = ""
) -> dict[str, str]:
    params = {f"artist{suffix}": artist, f"track{suffix}": title}
    if album:
        params[f"album{suffix}"] = album
    if duration:
        params[f"duration{suffix}"] = str(round(duration))
    return params


class Scrobbler:
    """Send the plays of one user to their Last.fm account, if they connected one."""

    def __init__(self, store: HistoryStore, client: LastFmClient | None, user_key: str) -> None:
        self.store = store
        self.client = client
        self.user_key = user_key
        self.login_token: str | None = None

    @property
    def account(self) -> LastFmAccount | None:
        return self.store.get_account(self.user_key) if self.client else None

    async def now_playing(self, track: TrackState) -> None:
        """Tell Last.fm what is playing. Losing one is harmless."""
        account = self.account
        if self.client is None or account is None:
            return
        try:
            await self.client.call(
                "track.updateNowPlaying",
                sk=account.session_key,
                **_track_params(track.artist, track.title, track.album, track.duration),
            )
        except LastFmError as error:
            self._rejected(error)
        except httpx.HTTPError as error:
            logger.info("Last.fm unreachable: %s", type(error).__name__)

    async def scrobble(self, play_id: int) -> None:
        """Queue a play and send everything that is waiting."""
        if self.account is None:
            return
        self.store.set_scrobble([play_id], "pending")
        await self.flush()

    async def flush(self) -> None:
        """Send queued plays; the ones that fail for now wait for the next song."""
        account = self.account
        plays = self.store.pending_scrobbles(self.user_key)
        if self.client is None or account is None or not plays:
            return
        params: dict[str, str] = {}
        for index, play in enumerate(plays):
            suffix = f"[{index}]"
            params |= _track_params(
                play["artist"], play["title"], play["album"], play["duration"], suffix
            )
            params[f"timestamp{suffix}"] = str(int(play["played_at"]))
        ids = [int(play["id"]) for play in plays]
        try:
            await self.client.call("track.scrobble", sk=account.session_key, **params)
        except LastFmError as error:
            if error.code not in _RETRY_CODES and error.code != _INVALID_SESSION:
                # Refused for its content: sending it again would block the next ones.
                self.store.set_scrobble(ids, "none")
            self._rejected(error)
        except httpx.HTTPError as error:
            logger.info("Last.fm unreachable, %d plays queued: %s", len(ids), type(error).__name__)
        else:
            self.store.set_scrobble(ids, "done")

    def _rejected(self, error: LastFmError) -> None:
        logger.warning("Last.fm error %d: %s", error.code, error)
        if error.code == _INVALID_SESSION:
            self.store.set_account(self.user_key, None)


__all__ = ["LastFmClient", "LastFmError", "Scrobbler"]
