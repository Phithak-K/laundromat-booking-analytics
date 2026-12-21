"""Health-check endpoint verifying MongoDB Replica Set, Redis, and WebSocket hub."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request

from app.config import Settings, get_settings
from app.db import DatabaseManager, get_db_manager
from app.schemas import (
    HealthResponse,
    MongoHealthStatus,
    RedisHealthStatus,
    WebSocketHealthStatus,
)
from app.services.ws_manager import WebSocketManager
from app.utils.serializers import utc_now

router = APIRouter(prefix="/api", tags=["health"])


@router.get("/health", response_model=HealthResponse, summary="Check API, MongoDB, Redis, and WebSocket status")
async def get_health(
    request: Request,
    db_manager: DatabaseManager = Depends(get_db_manager),
    settings: Settings = Depends(get_settings),
) -> HealthResponse:
    mongo_ok, replica_set, is_primary, mongo_detail = await db_manager.check_mongo_health()
    redis_ok, redis_detail = await db_manager.check_redis_health()

    ws_manager: WebSocketManager | None = getattr(request.app.state, "ws_manager", None)
    active_ws = ws_manager.active_connections if ws_manager is not None else 0

    overall_status = "ok" if (mongo_ok and redis_ok) else "degraded"

    return HealthResponse(
        status=overall_status,
        service=settings.app_name,
        version=settings.app_version,
        timestamp=utc_now(),
        mongo=MongoHealthStatus(
            connected=mongo_ok,
            replica_set=replica_set,
            is_primary=is_primary,
            detail=mongo_detail,
        ),
        redis=RedisHealthStatus(
            connected=redis_ok,
            detail=redis_detail,
        ),
        websocket=WebSocketHealthStatus(active_connections=active_ws),
    )
