"""Store utility tariff & operational settings (`store_settings` collection).

Supports both FLAT electricity rate and Thai PEA/MEA-style TOU (Time of Use):
  - On-Peak:  Monday–Friday 09:00–21:59 (Asia/Bangkok, UTC+7)
  - Off-Peak: Monday–Friday 22:00–08:59 & Saturday–Sunday all day
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Any

from pymongo import ReturnDocument
from pymongo.asynchronous.database import AsyncDatabase

from app.schemas import (
    AuditAction,
    AuditSeverity,
    ElectricityRateMode,
    StoreSettingsOut,
    StoreSettingsUpdate,
    TariffApplied,
)
from app.services import audit_service
from app.utils.serializers import ensure_utc, prepare_mongo_doc, serialize_mongo_doc, utc_now

SETTINGS_DOC_ID = "default"
BANGKOK_TZ = timezone(timedelta(hours=7))


def default_store_settings_doc(now: datetime | None = None) -> dict[str, Any]:
    """Return default Thai laundromat tariff settings (all rates in Decimal)."""
    return {
        "_id": SETTINGS_DOC_ID,
        "electricity_rate_mode": ElectricityRateMode.FLAT.value,
        "flat_rate_per_kwh_thb": Decimal("4.5000"),
        "tou_on_peak_rate_per_kwh_thb": Decimal("5.8000"),
        "tou_off_peak_rate_per_kwh_thb": Decimal("2.6500"),
        "water_rate_per_m3_thb": Decimal("22.0000"),
        "holding_grace_period_minutes": 15,
        "updated_at": now or utc_now(),
    }


def resolve_electricity_rate(
    settings: StoreSettingsOut,
    at_utc: datetime | None = None,
) -> tuple[Decimal, TariffApplied]:
    """Resolve active THB/kWh electricity rate according to FLAT or TOU schedule (Asia/Bangkok)."""
    if settings.electricity_rate_mode == ElectricityRateMode.FLAT:
        return settings.flat_rate_per_kwh_thb, TariffApplied.FLAT

    local_dt = ensure_utc(at_utc or utc_now()).astimezone(BANGKOK_TZ)
    is_weekday = local_dt.weekday() < 5  # Mon=0 .. Fri=4
    is_on_peak_hour = 9 <= local_dt.hour < 22
    if is_weekday and is_on_peak_hour:
        return settings.tou_on_peak_rate_per_kwh_thb, TariffApplied.TOU_ON_PEAK
    return settings.tou_off_peak_rate_per_kwh_thb, TariffApplied.TOU_OFF_PEAK


async def get_store_settings(db: AsyncDatabase[dict[str, Any]]) -> StoreSettingsOut:
    """Return store settings from MongoDB, provisioning defaults idempotently if absent."""
    doc = await db.store_settings.find_one({"_id": SETTINGS_DOC_ID})
    if doc is None:
        default_doc = default_store_settings_doc()
        await db.store_settings.update_one(
            {"_id": SETTINGS_DOC_ID},
            {"$setOnInsert": prepare_mongo_doc(default_doc)},
            upsert=True,
        )
        doc = await db.store_settings.find_one({"_id": SETTINGS_DOC_ID}) or default_doc
    return StoreSettingsOut.model_validate(serialize_mongo_doc(doc))


async def update_store_settings(
    db: AsyncDatabase[dict[str, Any]],
    payload: StoreSettingsUpdate,
) -> StoreSettingsOut:
    """Partially update store utility tariff settings (`FLAT`/`TOU` & water rate)."""
    # Ensure baseline doc exists first and capture before-state for Audit Trail
    before = await get_store_settings(db)

    updates: dict[str, Any] = {}
    if payload.electricity_rate_mode is not None:
        updates["electricity_rate_mode"] = payload.electricity_rate_mode.value
    if payload.flat_rate_per_kwh_thb is not None:
        updates["flat_rate_per_kwh_thb"] = payload.flat_rate_per_kwh_thb
    if payload.tou_on_peak_rate_per_kwh_thb is not None:
        updates["tou_on_peak_rate_per_kwh_thb"] = payload.tou_on_peak_rate_per_kwh_thb
    if payload.tou_off_peak_rate_per_kwh_thb is not None:
        updates["tou_off_peak_rate_per_kwh_thb"] = payload.tou_off_peak_rate_per_kwh_thb
    if payload.water_rate_per_m3_thb is not None:
        updates["water_rate_per_m3_thb"] = payload.water_rate_per_m3_thb
    if payload.holding_grace_period_minutes is not None:
        updates["holding_grace_period_minutes"] = payload.holding_grace_period_minutes

    updates["updated_at"] = utc_now()
    updated_doc = await db.store_settings.find_one_and_update(
        {"_id": SETTINGS_DOC_ID},
        {"$set": prepare_mongo_doc(updates)},
        return_document=ReturnDocument.AFTER,
    )
    after = (
        StoreSettingsOut.model_validate(serialize_mongo_doc(updated_doc))
        if updated_doc is not None
        else await get_store_settings(db)
    )

    diff: dict[str, str] = {}
    if before.electricity_rate_mode != after.electricity_rate_mode:
        diff["electricity_rate_mode"] = (
            f"{before.electricity_rate_mode.value} -> {after.electricity_rate_mode.value}"
        )
    if before.flat_rate_per_kwh_thb != after.flat_rate_per_kwh_thb:
        diff["flat_rate_per_kwh_thb"] = (
            f"{before.flat_rate_per_kwh_thb:.4f} -> {after.flat_rate_per_kwh_thb:.4f}"
        )
    if before.tou_on_peak_rate_per_kwh_thb != after.tou_on_peak_rate_per_kwh_thb:
        diff["tou_on_peak_rate_per_kwh_thb"] = (
            f"{before.tou_on_peak_rate_per_kwh_thb:.4f} -> {after.tou_on_peak_rate_per_kwh_thb:.4f}"
        )
    if before.tou_off_peak_rate_per_kwh_thb != after.tou_off_peak_rate_per_kwh_thb:
        diff["tou_off_peak_rate_per_kwh_thb"] = (
            f"{before.tou_off_peak_rate_per_kwh_thb:.4f} -> {after.tou_off_peak_rate_per_kwh_thb:.4f}"
        )
    if before.water_rate_per_m3_thb != after.water_rate_per_m3_thb:
        diff["water_rate_per_m3_thb"] = (
            f"{before.water_rate_per_m3_thb:.4f} -> {after.water_rate_per_m3_thb:.4f}"
        )
    if before.holding_grace_period_minutes != after.holding_grace_period_minutes:
        diff["holding_grace_period_minutes"] = (
            f"{before.holding_grace_period_minutes} -> {after.holding_grace_period_minutes}"
        )

    if diff:
        await audit_service.record_audit_log(
            db,
            action=AuditAction.TARIFF_SETTINGS_UPDATED,
            severity=AuditSeverity.MEDIUM,
            actor="OWNER",
            target_type="store_settings",
            target_id=SETTINGS_DOC_ID,
            summary=(
                f"อัปเดตอัตราค่าไฟ/ค่าน้ำ (โหมด {after.electricity_rate_mode.value} · "
                f"เปลี่ยนแปลง {len(diff)} รายการ)"
            ),
            changes=diff,
        )

    return after
