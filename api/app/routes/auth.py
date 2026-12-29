"""Customer authentication & test email notification routes (`/api/auth/*`)."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Request, status
from pymongo.asynchronous.database import AsyncDatabase

from app.config import Settings, get_settings
from app.db import DatabaseManager, get_db_manager, get_mongo_db
from app.schemas import (
    CustomerAuthResponse,
    CustomerLoginRequest,
    CustomerPreferencesUpdate,
    CustomerRegisterRequest,
    CustomerUserOut,
    TestEmailResponse,
)
from app.services import auth_service, email_service
from app.services.auth_service import require_customer_user

router = APIRouter(prefix="/api/auth", tags=["auth"])


@router.post(
    "/register",
    response_model=CustomerAuthResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Register a customer account (MongoDB `users` + Redis session + Welcome Email)",
)
async def register_route(
    payload: CustomerRegisterRequest,
    db_manager: DatabaseManager = Depends(get_db_manager),
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
    settings: Settings = Depends(get_settings),
) -> CustomerAuthResponse:
    return await auth_service.register_customer(db, db_manager.redis, payload, settings=settings)


@router.post(
    "/login",
    response_model=CustomerAuthResponse,
    summary="Log in with email & password to receive a Bearer token for booking & email alerts",
)
async def login_route(
    payload: CustomerLoginRequest,
    db_manager: DatabaseManager = Depends(get_db_manager),
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
    settings: Settings = Depends(get_settings),
) -> CustomerAuthResponse:
    return await auth_service.login_customer(db, db_manager.redis, payload, settings=settings)


@router.get(
    "/me",
    response_model=CustomerUserOut,
    summary="Return the currently signed-in customer profile",
)
async def me_route(
    current_user: CustomerUserOut = Depends(require_customer_user),
) -> CustomerUserOut:
    return current_user


@router.patch(
    "/preferences",
    response_model=CustomerUserOut,
    summary="Update customer notification preferences (email_notifications_enabled)",
)
async def update_preferences_route(
    payload: CustomerPreferencesUpdate,
    current_user: CustomerUserOut = Depends(require_customer_user),
    db: AsyncDatabase[dict[str, Any]] = Depends(get_mongo_db),
) -> CustomerUserOut:
    return await auth_service.update_customer_preferences(db, current_user.id, payload)


@router.post(
    "/logout",
    summary="Revoke the active customer Bearer session in Redis",
)
async def logout_route(
    request: Request,
    db_manager: DatabaseManager = Depends(get_db_manager),
    settings: Settings = Depends(get_settings),
) -> dict[str, bool]:
    auth_header = request.headers.get("Authorization", "")
    if auth_header.lower().startswith("bearer "):
        await auth_service.logout_customer(auth_header[7:].strip(), db_manager.redis, settings=settings)
    return {"logged_out": True}


@router.post(
    "/test-email",
    response_model=TestEmailResponse,
    summary="Send a live SMTP test notification to the signed-in customer's email address",
)
async def test_email_route(
    current_user: CustomerUserOut = Depends(require_customer_user),
    settings: Settings = Depends(get_settings),
) -> TestEmailResponse:
    sent, detail = await email_service.send_email(
        to_email=current_user.email,
        subject="[SpinFlow] ทดสอบระบบแจ้งเตือนอีเมลสำเร็จ!",
        plain_text=f"สวัสดีคุณ {current_user.display_name} ระบบแจ้งเตือนอีเมล SpinFlow Smart Laundromat พร้อมใช้งานแล้ว",
        html_body=email_service.build_branded_html(
            "ทดสอบแจ้งเตือนอีเมลสำเร็จ!",
            "SMTP TEST",
            [
                f"สวัสดีคุณ <strong>{email_service.escape_html(current_user.display_name)}</strong>,",
                "ระบบแจ้งเตือนอีเมลของ <strong>SpinFlow Smart Laundromat</strong> เชื่อมต่อ SMTP สำเร็จเรียบร้อยแล้ว",
                "เมื่อคุณจองคิว เริ่มซัก ซักเสร็จ หรือผ้าถูกย้ายเข้าช่องพัก ระบบจะแจ้งเตือนมายังอีเมลนี้ทันทีครับ",
            ],
            highlight=f"ผู้รับ: {current_user.email}",
        ),
        settings=settings,
    )
    return TestEmailResponse(sent=sent, detail=detail, recipient=current_user.email)
