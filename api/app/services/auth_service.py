"""Customer authentication service using MongoDB `users` + PBKDF2 + Redis session revocation.

Tokens use HMAC-SHA256 signed payloads (`base64url(json).base64url(sig)`) paired with
Redis session / revocation keys (`auth:session:{jti}` and `auth:revoked:{jti}`).
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import secrets
import time
from typing import Any

from fastapi import Depends, HTTPException, Request, status
from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import DuplicateKeyError
import redis.asyncio as aioredis

from app.config import Settings, get_settings
from app.db import DatabaseManager, USERS_COLLECTION, get_db_manager, get_mongo_db
from app.schemas import (
    CustomerAuthResponse,
    CustomerLoginRequest,
    CustomerPreferencesUpdate,
    CustomerRegisterRequest,
    CustomerUserOut,
)
from app.services import email_service
from app.utils.serializers import (
    object_id_to_str,
    prepare_mongo_doc,
    serialize_mongo_doc,
    str_to_object_id,
    utc_now,
)

logger = logging.getLogger(__name__)

_PASSWORD_ITERATIONS = 120_000
LOGIN_MAX_FAILED_ATTEMPTS = 5
LOGIN_LOCKOUT_SECONDS = 300


def login_rate_limit_key(email: str) -> str:
    """Return Redis counter key tracking failed customer login attempts per email."""
    return f"ratelimit:auth_login:{email.strip().lower()}"


async def _check_login_rate_limit(redis_client: aioredis.Redis | None, email: str) -> None:
    if redis_client is None:
        return
    key = login_rate_limit_key(email)
    try:
        raw_count = await redis_client.get(key)
        if raw_count is not None and int(raw_count) >= LOGIN_MAX_FAILED_ATTEMPTS:
            ttl = await redis_client.ttl(key)
            retry_after = int(ttl) if isinstance(ttl, int) and ttl > 0 else LOGIN_LOCKOUT_SECONDS
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"พยายามเข้าสู่ระบบผิดเกินกำหนด กรุณารอ {retry_after} วินาทีแล้วลองใหม่อีกครั้ง",
                headers={"Retry-After": str(retry_after)},
            )
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        logger.warning("Redis login rate-limit check skipped for %s (%s)", email, exc)


async def _record_failed_login_attempt(redis_client: aioredis.Redis | None, email: str) -> None:
    if redis_client is None:
        return
    key = login_rate_limit_key(email)
    try:
        count = int(await redis_client.incr(key))
        if count == 1:
            await redis_client.expire(key, LOGIN_LOCKOUT_SECONDS)
    except Exception as exc:  # noqa: BLE001
        logger.warning("Redis login rate-limit increment skipped for %s (%s)", email, exc)


async def _clear_login_rate_limit(redis_client: aioredis.Redis | None, email: str) -> None:
    if redis_client is None:
        return
    try:
        await redis_client.delete(login_rate_limit_key(email))
    except Exception as exc:  # noqa: BLE001
        logger.warning("Redis login rate-limit cleanup skipped for %s (%s)", email, exc)


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        salt.encode("utf-8"),
        _PASSWORD_ITERATIONS,
    ).hex()
    return f"pbkdf2_sha256${_PASSWORD_ITERATIONS}${salt}${digest}"


def verify_password(password: str, stored_hash: str | None) -> bool:
    if not password or not stored_hash:
        return False
    parts = stored_hash.split("$")
    if len(parts) != 4 or parts[0] != "pbkdf2_sha256":
        return False
    try:
        iterations = int(parts[1])
    except ValueError:
        return False
    salt, expected_hex = parts[2], parts[3]
    computed_hex = hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        salt.encode("utf-8"),
        iterations,
    ).hex()
    return hmac.compare_digest(computed_hex, expected_hex)


def _b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64url_decode(data: str) -> bytes:
    padding = "=" * ((4 - len(data) % 4) % 4)
    return base64.urlsafe_b64decode(data + padding)


def create_access_token(
    *,
    user_id: str,
    email: str,
    secret_key: str,
    ttl_seconds: int = 604800,
) -> tuple[str, str, int]:
    """Return `(signed_token, jti, exp_epoch)`."""
    now_ts = int(time.time())
    exp_ts = now_ts + max(60, ttl_seconds)
    jti = secrets.token_hex(16)
    payload = {"sub": user_id, "email": email, "jti": jti, "iat": now_ts, "exp": exp_ts}
    payload_b64 = _b64url_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    sig = hmac.new(secret_key.encode("utf-8"), payload_b64.encode("ascii"), hashlib.sha256).digest()
    token = f"{payload_b64}.{_b64url_encode(sig)}"
    return token, jti, exp_ts


def decode_access_token(token: str, secret_key: str) -> dict[str, Any] | None:
    """Verify signature and expiry of a signed access token; returns payload dict or None."""
    try:
        parts = token.strip().split(".")
        if len(parts) != 2:
            return None
        payload_b64, sig_b64 = parts
        expected_sig = hmac.new(
            secret_key.encode("utf-8"),
            payload_b64.encode("ascii"),
            hashlib.sha256,
        ).digest()
        provided_sig = _b64url_decode(sig_b64)
        if not hmac.compare_digest(expected_sig, provided_sig):
            return None
        payload: dict[str, Any] = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
        if int(payload.get("exp", 0)) < int(time.time()):
            return None
        if not payload.get("sub") or not payload.get("jti"):
            return None
        return payload
    except Exception:  # noqa: BLE001
        return None


def _to_user_out(doc: dict[str, Any]) -> CustomerUserOut:
    data = serialize_mongo_doc(doc)
    data.pop("password_hash", None)
    return CustomerUserOut.model_validate(data)


async def register_customer(
    db: AsyncDatabase[dict[str, Any]],
    redis_client: aioredis.Redis | None,
    payload: CustomerRegisterRequest,
    *,
    settings: Settings | None = None,
) -> CustomerAuthResponse:
    cfg = settings or get_settings()
    now = utc_now()
    existing = await db[USERS_COLLECTION].find_one({"email": payload.email})
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="อีเมลนี้ถูกสมัครใช้งานไปแล้ว กรุณาเข้าสู่ระบบแทน",
        )

    user_doc: dict[str, Any] = {
        "email": payload.email,
        "display_name": payload.display_name.strip(),
        "password_hash": hash_password(payload.password),
        "role": "CUSTOMER",
        "email_notifications_enabled": True,
        "created_at": now,
        "updated_at": now,
    }
    try:
        res = await db[USERS_COLLECTION].insert_one(prepare_mongo_doc(user_doc))
    except DuplicateKeyError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="อีเมลนี้ถูกสมัครใช้งานไปแล้ว กรุณาเข้าสู่ระบบแทน",
        ) from exc

    user_doc["_id"] = res.inserted_id
    user_id = object_id_to_str(res.inserted_id)
    token, jti, _ = create_access_token(
        user_id=user_id,
        email=payload.email,
        secret_key=cfg.auth_secret_key,
        ttl_seconds=cfg.auth_token_ttl_seconds,
    )

    if redis_client is not None:
        try:
            await redis_client.set(f"auth:session:{jti}", user_id, ex=cfg.auth_token_ttl_seconds)
        except Exception as exc:  # noqa: BLE001
            logger.warning("Failed to persist Redis auth session: %s", exc)

    email_service.notify_welcome(to_email=payload.email, display_name=user_doc["display_name"])

    return CustomerAuthResponse(access_token=token, user=_to_user_out(user_doc))


async def login_customer(
    db: AsyncDatabase[dict[str, Any]],
    redis_client: aioredis.Redis | None,
    payload: CustomerLoginRequest,
    *,
    settings: Settings | None = None,
) -> CustomerAuthResponse:
    cfg = settings or get_settings()
    await _check_login_rate_limit(redis_client, payload.email)

    user_doc = await db[USERS_COLLECTION].find_one({"email": payload.email})
    if user_doc is None or not verify_password(payload.password, user_doc.get("password_hash")):
        await _record_failed_login_attempt(redis_client, payload.email)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="อีเมลหรือรหัสผ่านไม่ถูกต้อง",
        )

    await _clear_login_rate_limit(redis_client, payload.email)

    user_id = object_id_to_str(user_doc["_id"])
    token, jti, _ = create_access_token(
        user_id=user_id,
        email=str(user_doc["email"]),
        secret_key=cfg.auth_secret_key,
        ttl_seconds=cfg.auth_token_ttl_seconds,
    )

    if redis_client is not None:
        try:
            await redis_client.set(f"auth:session:{jti}", user_id, ex=cfg.auth_token_ttl_seconds)
        except Exception as exc:  # noqa: BLE001
            logger.warning("Failed to persist Redis auth session: %s", exc)

    return CustomerAuthResponse(access_token=token, user=_to_user_out(user_doc))


async def update_customer_preferences(
    db: AsyncDatabase[dict[str, Any]],
    user_id: str,
    payload: CustomerPreferencesUpdate,
) -> CustomerUserOut:
    """Persist customer notification preferences (e.g. email_notifications_enabled)."""
    user_oid = str_to_object_id(user_id)
    now = utc_now()
    await db[USERS_COLLECTION].update_one(
        {"_id": user_oid},
        {
            "$set": prepare_mongo_doc(
                {
                    "email_notifications_enabled": payload.email_notifications_enabled,
                    "updated_at": now,
                }
            )
        },
    )
    updated_doc = await db[USERS_COLLECTION].find_one({"_id": user_oid})
    if updated_doc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Customer account not found.")
    return _to_user_out(updated_doc)


async def logout_customer(
    token: str,
    redis_client: aioredis.Redis | None,
    *,
    settings: Settings | None = None,
) -> None:
    cfg = settings or get_settings()
    decoded = decode_access_token(token, cfg.auth_secret_key)
    if decoded is None or redis_client is None:
        return
    jti = str(decoded["jti"])
    remaining = max(60, int(decoded["exp"]) - int(time.time()))
    try:
        await redis_client.delete(f"auth:session:{jti}")
        await redis_client.set(f"auth:revoked:{jti}", "1", ex=remaining)
    except Exception as exc:  # noqa: BLE001
        logger.warning("Failed to revoke Redis auth session: %s", exc)


def _extract_bearer_token(request: Request) -> str | None:
    auth_header = request.headers.get("Authorization", "")
    if not auth_header.lower().startswith("bearer "):
        return None
    token = auth_header[7:].strip()
    return token or None


async def resolve_customer_from_token(
    token: str | None,
    db: AsyncDatabase[dict[str, Any]],
    redis_client: aioredis.Redis | None,
    settings: Settings,
) -> CustomerUserOut | None:
    if not token:
        return None
    decoded = decode_access_token(token, settings.auth_secret_key)
    if decoded is None:
        return None

    jti = str(decoded["jti"])
    if redis_client is not None:
        try:
            revoked = await redis_client.get(f"auth:revoked:{jti}")
            if revoked is not None:
                return None
        except Exception:  # noqa: BLE001
            pass

    try:
        user_oid = str_to_object_id(str(decoded["sub"]))
    except ValueError:
        return None

    user_doc = await db[USERS_COLLECTION].find_one({"_id": user_oid})
    if user_doc is None:
        return None
    return _to_user_out(user_doc)


async def get_optional_customer_user(
    request: Request,
    db_manager: DatabaseManager = Depends(get_db_manager),
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
    settings: Settings = Depends(get_settings),
) -> CustomerUserOut | None:
    token = _extract_bearer_token(request)
    return await resolve_customer_from_token(token, db, db_manager.redis, settings)


async def require_customer_user(
    request: Request,
    db_manager: DatabaseManager = Depends(get_db_manager),
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
    settings: Settings = Depends(get_settings),
) -> CustomerUserOut:
    token = _extract_bearer_token(request)
    user = await resolve_customer_from_token(token, db, db_manager.redis, settings)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="กรุณาเข้าสู่ระบบก่อนจองคิวเพื่อรับการแจ้งเตือนทางอีเมล",
        )
    return user
