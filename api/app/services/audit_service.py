"""Immutable Audit Trail service (`audit_logs` collection) for critical owner operations.

Tracks high-impact operational & financial changes for post-incident review:
  - `LOCKER_MANUAL_OVERRIDE` (HIGH): bypassing a 4-digit locker PIN via owner override
  - `TARIFF_SETTINGS_UPDATED` (MEDIUM): changing FLAT/TOU mode or electricity/water rates
  - `MAINTENANCE_RECORDED` (INFO): drum cleaning, repair, or cycle counter baseline reset
  - `MACHINE_UPDATED` (MEDIUM): owner updating machine status, pricing, or maintenance threshold
"""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Any

from bson import Decimal128, ObjectId
from pymongo import DESCENDING
from pymongo.asynchronous.database import AsyncDatabase

from app.db import AUDIT_LOGS_COLLECTION
from app.schemas import AuditAction, AuditLogOut, AuditSeverity
from app.utils.serializers import serialize_mongo_doc, utc_now


def _normalize_audit_value(value: Any) -> Any:
    """Convert BSON/Decimal/datetime values inside `changes` to clean JSON-friendly primitives."""
    if isinstance(value, Decimal128):
        return str(value.to_decimal())
    if isinstance(value, Decimal):
        return str(value)
    if isinstance(value, ObjectId):
        return str(value)
    if isinstance(value, datetime):
        return value.isoformat()
    if isinstance(value, dict):
        return {str(k): _normalize_audit_value(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_normalize_audit_value(v) for v in value]
    return value


async def record_audit_log(
    db: AsyncDatabase[dict[str, Any]],
    *,
    action: AuditAction,
    severity: AuditSeverity,
    actor: str,
    target_type: str,
    target_id: str,
    summary: str,
    changes: dict[str, Any] | None = None,
    session: Any = None,
) -> AuditLogOut:
    """Append an immutable audit log document (participating in `session` transaction if provided)."""
    now = utc_now()
    doc: dict[str, Any] = {
        "action": action.value,
        "severity": severity.value,
        "actor": actor.strip()[:60] or "OWNER",
        "target_type": target_type.strip()[:40],
        "target_id": target_id.strip()[:60],
        "summary": summary.strip()[:300],
        "changes": _normalize_audit_value(changes or {}),
        "created_at": now,
    }
    res = await db[AUDIT_LOGS_COLLECTION].insert_one(doc, session=session)
    doc["_id"] = res.inserted_id
    return AuditLogOut.model_validate(serialize_mongo_doc(doc))


async def list_audit_logs(
    db: AsyncDatabase[dict[str, Any]],
    *,
    action: AuditAction | None = None,
    limit: int = 40,
) -> list[AuditLogOut]:
    """Return recent audit trail entries ordered newest-first."""
    query: dict[str, Any] = {}
    if action is not None:
        query["action"] = action.value

    docs = (
        await db[AUDIT_LOGS_COLLECTION]
        .find(query)
        .sort("created_at", DESCENDING)
        .limit(limit)
        .to_list(length=limit)
    )
    return [AuditLogOut.model_validate(serialize_mongo_doc(doc)) for doc in docs]
