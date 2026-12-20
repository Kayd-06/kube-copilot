"""Approver authentication for safe actions.

Approvers are configured accounts (username + PBKDF2 password hash, and/or a
hashed API token). Signing in returns a stateless bearer token signed with
HMAC-SHA256, so any backend replica that shares the signing secret accepts it.
Only hashes are configured; plaintext passwords and API tokens are never stored.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import secrets
import threading
import time
from dataclasses import dataclass
from pathlib import Path

from app.config import Settings

logger = logging.getLogger(__name__)

PBKDF2_ITERATIONS = 600_000
_HASH_PREFIX = "pbkdf2_sha256"
_TOKEN_PREFIX = "kca1"
USERNAME_MAX = 80


class ApproverAuthConfigError(ValueError):
    """The approver configuration is unusable."""


def _b64e(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64d(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


# ------------------------------------------------------------------ password hashes
def hash_password(password: str, iterations: int = PBKDF2_ITERATIONS, salt: bytes | None = None) -> str:
    if not password:
        raise ValueError("password must not be empty")
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations)
    return f"{_HASH_PREFIX}${iterations}${_b64e(salt)}${_b64e(digest)}"


def verify_password(password: str, encoded: str) -> bool:
    try:
        prefix, iterations, salt, digest = encoded.split("$")
        if prefix != _HASH_PREFIX:
            return False
        expected = _b64d(digest)
        actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), _b64d(salt), int(iterations))
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(actual, expected)


def hash_api_token(token: str) -> str:
    """API tokens are high-entropy random strings, so a plain SHA-256 is enough."""
    return "sha256$" + hashlib.sha256(token.encode("utf-8")).hexdigest()


# Used to spend the same time on unknown usernames as on known ones.
_DUMMY_HASH = hash_password(secrets.token_hex(8), iterations=10_000)


@dataclass(frozen=True)
class Approver:
    username: str
    password_hash: str | None = None
    token_hash: str | None = None


@dataclass(frozen=True)
class Identity:
    username: str
    method: str  # "session" (signed-in bearer token) or "api_token"


def parse_approvers(raw: str) -> dict[str, Approver]:
    """Parse the JSON approver list: [{"username": ..., "password_hash": ..., "token_hash": ...}]."""
    raw = (raw or "").strip()
    if not raw:
        return {}
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise ApproverAuthConfigError(f"approvers is not valid JSON: {exc.msg}") from exc
    if not isinstance(data, list):
        raise ApproverAuthConfigError("approvers must be a JSON list")
    out: dict[str, Approver] = {}
    for i, item in enumerate(data):
        if not isinstance(item, dict):
            raise ApproverAuthConfigError(f"approver #{i + 1} must be an object")
        username = str(item.get("username", "")).strip()
        if not username or len(username) > USERNAME_MAX or any(c.isspace() for c in username):
            raise ApproverAuthConfigError(f"approver #{i + 1}: username must be 1-{USERNAME_MAX} chars without spaces")
        if "password" in item or "token" in item:
            raise ApproverAuthConfigError(
                f"approver {username!r}: plaintext 'password'/'token' is not accepted; use password_hash/token_hash"
            )
        pw = item.get("password_hash") or None
        tok = item.get("token_hash") or None
        if pw is not None and not str(pw).startswith(_HASH_PREFIX + "$"):
            raise ApproverAuthConfigError(f"approver {username!r}: password_hash must start with '{_HASH_PREFIX}$'")
        if tok is not None and not str(tok).startswith("sha256$"):
            raise ApproverAuthConfigError(f"approver {username!r}: token_hash must start with 'sha256$'")
        if pw is None and tok is None:
            raise ApproverAuthConfigError(f"approver {username!r}: needs password_hash or token_hash")
        if username in out:
            raise ApproverAuthConfigError(f"duplicate approver {username!r}")
        out[username] = Approver(username, pw, tok)
    return out


class ApproverAuth:
    def __init__(self, settings: Settings, clock=time.time) -> None:
        self.settings = settings
        self._clock = clock
        self.config_error: str | None = None
        self.approvers: dict[str, Approver] = {}
        try:
            raw = settings.actions_approvers
            if settings.actions_approvers_file:
                raw = Path(settings.actions_approvers_file).expanduser().read_text(encoding="utf-8")
            self.approvers = parse_approvers(raw)
        except (ApproverAuthConfigError, OSError) as exc:
            self.config_error = str(exc)
            logger.error("Approver authentication is misconfigured: %s", exc)
        if settings.actions_auth_secret:
            self._secret = settings.actions_auth_secret.encode("utf-8")
            self.secret_ephemeral = False
        elif settings.shared_actions_store() and self.config_error is None:
            # Each replica would otherwise sign with its own random secret, so a session from
            # one replica would be rejected by the others. Fail closed instead.
            self.config_error = (
                "ACTIONS_AUTH_SECRET must be set when ACTIONS_STORE_BACKEND=kubernetes "
                "(replicas share sessions only if they share the signing secret)"
            )
            logger.error("Approver authentication is misconfigured: %s", self.config_error)
            self._secret = secrets.token_bytes(32)
            self.secret_ephemeral = True
        else:
            self._secret = secrets.token_bytes(32)
            self.secret_ephemeral = True
        # Set to a SharedLoginThrottle when replicas share state through the Kubernetes API.
        self.shared_throttle = None
        self._failures: dict[str, list[float]] = {}
        self._lock = threading.Lock()

    @property
    def required(self) -> bool:
        return self.settings.actions_approver_auth_required

    @property
    def configured(self) -> bool:
        return bool(self.approvers) and self.config_error is None

    # -------------------------------------------------------------- login throttle
    def _recent_failures(self, username: str) -> int:
        window = self.settings.actions_auth_login_window_seconds
        now = self._clock()
        with self._lock:
            kept = [t for t in self._failures.get(username, []) if now - t < window]
            self._failures[username] = kept
            return len(kept)

    def _record_failure(self, username: str) -> None:
        with self._lock:
            self._failures.setdefault(username, []).append(self._clock())

    def login_blocked(self, username: str) -> bool:
        if self.shared_throttle is not None:
            return self.shared_throttle.blocked(username)
        return self._recent_failures(username) >= self.settings.actions_auth_max_login_failures

    def _fail(self, username: str) -> None:
        if self.shared_throttle is not None:
            self.shared_throttle.record_failure(username)
        else:
            self._record_failure(username)

    # -------------------------------------------------------------- sessions
    def _sign(self, payload: bytes) -> str:
        return _b64e(hmac.new(self._secret, payload, hashlib.sha256).digest())

    def issue_token(self, username: str) -> tuple[str, int]:
        exp = int(self._clock()) + self.settings.actions_auth_token_ttl_seconds
        payload = json.dumps({"sub": username, "exp": exp}, separators=(",", ":")).encode("utf-8")
        body = _b64e(payload)
        return f"{_TOKEN_PREFIX}.{body}.{self._sign(body.encode('ascii'))}", exp

    def login(self, username: str, password: str) -> tuple[str, int] | None:
        approver = self.approvers.get(username)
        if approver is None or approver.password_hash is None:
            verify_password(password, _DUMMY_HASH)
            self._fail(username)
            return None
        if not verify_password(password, approver.password_hash):
            self._fail(username)
            return None
        if self.shared_throttle is not None:
            self.shared_throttle.clear(username)
        with self._lock:
            self._failures.pop(username, None)
        return self.issue_token(username)

    def _verify_session(self, token: str) -> Identity | None:
        try:
            prefix, body, sig = token.split(".")
        except ValueError:
            return None
        if prefix != _TOKEN_PREFIX:
            return None
        if not hmac.compare_digest(self._sign(body.encode("ascii")), sig):
            return None
        try:
            payload = json.loads(_b64d(body))
            username, exp = str(payload["sub"]), int(payload["exp"])
        except (ValueError, KeyError, TypeError):
            return None
        if exp <= self._clock() or username not in self.approvers:
            return None
        return Identity(username, "session")

    def _verify_api_token(self, token: str) -> Identity | None:
        digest = hash_api_token(token)
        for approver in self.approvers.values():
            if approver.token_hash and hmac.compare_digest(approver.token_hash, digest):
                return Identity(approver.username, "api_token")
        return None

    def authenticate(self, authorization: str | None) -> Identity | None:
        """Resolve an ``Authorization: Bearer <token>`` header to an approver."""
        if not authorization or self.config_error:
            return None
        scheme, _, token = authorization.partition(" ")
        token = token.strip()
        if scheme.lower() != "bearer" or not token:
            return None
        if token.startswith(_TOKEN_PREFIX + "."):
            return self._verify_session(token)
        return self._verify_api_token(token)
