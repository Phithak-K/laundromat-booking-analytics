"""FastAPI application entrypoint with async lifespan, CORS, security headers, and WS hub."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
import logging
from typing import Awaitable, Callable

from fastapi import FastAPI, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pymongo.errors import PyMongoError

from app.config import Settings, get_settings
from app.db import DatabaseManager
from app.routes import (
    analytics,
    auth,
    bookings,
    health,
    holding,
    machines,
    settings as settings_route,
    simulator,
    weather,
)
from app.seed import seed_initial_data
from app.services.lifecycle_service import (
    BackgroundHoldSweeper,
    recover_interrupted_running_machines,
)
from app.services.simulator_service import SimulatorCycleManager
from app.services.ws_manager import WebSocketManager

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Connect MongoDB/Redis, ensure indexes & Time-Series collection, seed, and manage WS hub."""
    settings: Settings = get_settings()
    logging.basicConfig(level=getattr(logging, settings.log_level.upper(), logging.INFO))

    db_manager = DatabaseManager(settings)
    ws_manager = WebSocketManager()
    cycle_manager = SimulatorCycleManager()
    hold_sweeper = BackgroundHoldSweeper(interval_seconds=settings.hold_sweep_interval_seconds)

    app.state.db_manager = db_manager
    app.state.ws_manager = ws_manager
    app.state.cycle_manager = cycle_manager
    app.state.hold_sweeper = hold_sweeper

    await db_manager.connect()

    if db_manager.db is not None:
        mongo_ok, _, is_primary, _ = await db_manager.check_mongo_health()
        if mongo_ok and is_primary:
            if settings.auto_seed_on_startup:
                await seed_initial_data(db_manager.db)
            await recover_interrupted_running_machines(db_manager.db, db_manager.redis)
            await hold_sweeper.start(db_manager.db, db_manager.redis)
        else:
            logger.info("Skipping startup seed/recovery because MongoDB primary is not ready.")

    await ws_manager.start_change_stream_watcher(db_manager.db)

    try:
        yield
    finally:
        await hold_sweeper.stop()
        await cycle_manager.stop_all()
        await ws_manager.stop_change_stream_watcher()
        await db_manager.close()


def create_app() -> FastAPI:
    """Create and configure the FastAPI application instance."""
    settings = get_settings()

    app = FastAPI(
        title="SpinFlow — Smart Laundromat Booking & Analytics API",
        version=settings.app_version,
        description=(
            "Smart Laundromat Queue Booking, Graceful Turnover, Virtual IoT Simulator, "
            "and NoSQL Analytics API powered by FastAPI, PyMongo Native AsyncMongoClient, "
            "MongoDB 8 Replica Set (Transactions + Change Streams + Time-Series), and Redis 7."
        ),
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "X-Request-ID", "X-Owner-Passcode"],
        expose_headers=["Content-Disposition"],
    )

    @app.middleware("http")
    async def add_security_headers(
        request: Request,
        call_next: Callable[[Request], Awaitable[Response]],
    ) -> Response:
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
        return response

    @app.exception_handler(PyMongoError)
    async def handle_pymongo_error(request: Request, exc: PyMongoError) -> JSONResponse:
        logger.warning("MongoDB error on %s %s: %s", request.method, request.url.path, exc)
        return JSONResponse(
            status_code=503,
            content={
                "detail": (
                    "MongoDB is currently unreachable (port 27018). "
                    "Start Docker Desktop and run 'docker compose up -d --build'."
                )
            },
        )

    app.include_router(health.router)
    app.include_router(auth.router)
    app.include_router(weather.router)
    app.include_router(settings_route.router)
    app.include_router(machines.router)
    app.include_router(bookings.router)
    app.include_router(holding.router)
    app.include_router(simulator.router)
    app.include_router(analytics.router)

    @app.websocket("/ws/live")
    async def live_updates_socket(websocket: WebSocket) -> None:
        """Live WebSocket channel ready for MongoDB Change Streams & simulator telemetry."""
        ws_manager: WebSocketManager = app.state.ws_manager
        await ws_manager.connect(websocket)
        try:
            await websocket.send_json(
                {
                    "type": "connected",
                    "message": "Subscribed to SpinFlow live updates.",
                }
            )
            while True:
                client_msg = await websocket.receive_text()
                if client_msg.strip().lower() == "ping":
                    await websocket.send_json({"type": "pong"})
        except WebSocketDisconnect:
            await ws_manager.disconnect(websocket)

    return app


app = create_app()
