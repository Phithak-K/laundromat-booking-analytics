"""Cryptographic helpers for LOCKER 4-digit PIN generation and verification.

Uses Python standard library `secrets`, `hashlib.pbkdf2_hmac`, and `hmac.compare_digest`
so `LOCKER` PINs are never stored in plaintext in MongoDB and require zero extra deps.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets

_PBKDF2_ITERATIONS = 120_000
_SCHEME_PREFIX = "pbkdf2_sha256"


def generate_locker_pin() -> str:
    """Generate a cryptographically secure 4-digit numeric PIN (0000-9999)."""
    return f"{secrets.randbelow(10_000):04d}"


def hash_locker_pin(pin: str) -> str:
    """Return a salted PBKDF2-HMAC-SHA256 hash string for a 4-digit PIN."""
    if not (len(pin) == 4 and pin.isdigit()):
        raise ValueError("Locker PIN must be exactly 4 numeric digits.")
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", pin.encode("utf-8"), salt, _PBKDF2_ITERATIONS)
    return f"{_SCHEME_PREFIX}${salt.hex()}${digest.hex()}"


def verify_locker_pin(pin: str, stored_hash: str | None) -> bool:
    """Constant-time verification of a 4-digit PIN against a stored PBKDF2 hash."""
    if not stored_hash or not (len(pin) == 4 and pin.isdigit()):
        return False
    parts = stored_hash.split("$")
    if len(parts) != 3 or parts[0] != _SCHEME_PREFIX:
        return False
    _, salt_hex, expected_hex = parts
    try:
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(expected_hex)
    except ValueError:
        return False
    computed = hashlib.pbkdf2_hmac("sha256", pin.encode("utf-8"), salt, _PBKDF2_ITERATIONS)
    return hmac.compare_digest(computed, expected)
