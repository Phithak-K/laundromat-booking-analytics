"""Lightweight constant-time Owner Passcode guard for privileged `/owner` routes.

Design:
  - In Demo Mode (`ENFORCE_OWNER_AUTH=false`, default for academic/portfolio review),
    owner routes stay accessible out of the box without forcing account signup, while
    still rejecting an explicitly wrong `X-Owner-Passcode` header with HTTP 401.
  - When `ENFORCE_OWNER_AUTH=true`, all owner-privileged routes strictly require a
    matching `X-Owner-Passcode` header verified via constant-time `hmac.compare_digest`.
"""

from __future__ import annotations

import hmac

from fastapi import HTTPException, Request, status

from app.config import get_settings

OWNER_PASSCODE_HEADER = "X-Owner-Passcode"


def verify_owner_passcode(provided: str | None, expected: str) -> bool:
    """Constant-time verification of the owner passcode."""
    if not provided or not expected:
        return False
    return hmac.compare_digest(provided.strip().encode("utf-8"), expected.strip().encode("utf-8"))


def is_owner_request(request: Request) -> bool:
    """Return True when the caller supplied a valid `X-Owner-Passcode` header.

    Raises HTTP 401 if an explicit `X-Owner-Passcode` header is present but invalid.
    """
    settings = get_settings()
    provided = request.headers.get(OWNER_PASSCODE_HEADER)
    if provided is None:
        return False
    if not verify_owner_passcode(provided, settings.owner_passcode):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid X-Owner-Passcode header.",
        )
    return True


async def require_owner_access(request: Request) -> None:
    """FastAPI dependency guarding owner-privileged endpoints."""
    settings = get_settings()
    provided = request.headers.get(OWNER_PASSCODE_HEADER)

    if settings.enforce_owner_auth:
        if not verify_owner_passcode(provided, settings.owner_passcode):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Owner passcode required or invalid (provide X-Owner-Passcode header).",
            )
        return

    # Demo Mode: allow unauthenticated demo access, but still reject an explicitly wrong header
    if provided is not None and not verify_owner_passcode(provided, settings.owner_passcode):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid X-Owner-Passcode header.",
        )
