"""Safe serialization helpers for MongoDB ObjectId, Decimal128, and UTC datetimes.

All monetary and utility-cost values MUST use Python `decimal.Decimal` paired with
MongoDB `bson.decimal128.Decimal128` — never binary `float`.
"""

from collections.abc import Mapping
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from typing import Any

from bson import ObjectId
from bson.decimal128 import Decimal128

TWO_PLACES = Decimal("0.01")
FOUR_PLACES = Decimal("0.0001")


def utc_now() -> datetime:
    """Return current timezone-aware UTC datetime."""
    return datetime.now(timezone.utc)


def ensure_utc(dt: datetime) -> datetime:
    """Normalize a naive or timezone-aware datetime to UTC."""
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def object_id_to_str(value: ObjectId | str) -> str:
    """Convert an ObjectId (or valid hex string) to its 24-character hex string."""
    if isinstance(value, ObjectId):
        return str(value)
    if isinstance(value, str) and ObjectId.is_valid(value):
        return value
    raise ValueError(f"Invalid ObjectId value: {value!r}")


def str_to_object_id(value: str) -> ObjectId:
    """Convert a 24-character hex string to a BSON ObjectId."""
    if not isinstance(value, str) or not ObjectId.is_valid(value):
        raise ValueError(f"Invalid ObjectId string: {value!r}")
    return ObjectId(value)


def decimal_to_decimal128(
    value: Decimal | Decimal128 | str | int,
    *,
    quantize_exp: Decimal | None = None,
) -> Decimal128:
    """Convert a Decimal-safe value to BSON Decimal128, rejecting binary float/bool."""
    if isinstance(value, (bool, float)):
        raise TypeError("Binary float/bool is not allowed for Decimal128 conversion; use Decimal or str.")
    if isinstance(value, Decimal128):
        dec = value.to_decimal()
    elif isinstance(value, Decimal):
        dec = value
    elif isinstance(value, (str, int)):
        try:
            dec = Decimal(str(value))
        except InvalidOperation as exc:
            raise ValueError(f"Invalid decimal string: {value!r}") from exc
    else:
        raise TypeError(f"Unsupported type for Decimal128 conversion: {type(value).__name__}")

    if not dec.is_finite():
        raise ValueError("Decimal value must be finite (NaN/Infinity is not allowed).")

    if quantize_exp is not None:
        dec = dec.quantize(quantize_exp, rounding=ROUND_HALF_UP)

    return Decimal128(dec)


def decimal128_to_decimal(value: Decimal128 | Decimal | str | int) -> Decimal:
    """Convert BSON Decimal128 (or Decimal-safe scalar) to Python Decimal."""
    if isinstance(value, (bool, float)):
        raise TypeError("Binary float/bool is not allowed; expected Decimal128, Decimal, int, or str.")
    if isinstance(value, Decimal128):
        dec = value.to_decimal()
    elif isinstance(value, Decimal):
        dec = value
    elif isinstance(value, (str, int)):
        try:
            dec = Decimal(str(value))
        except InvalidOperation as exc:
            raise ValueError(f"Invalid decimal value: {value!r}") from exc
    else:
        raise TypeError(f"Unsupported type for Decimal conversion: {type(value).__name__}")

    if not dec.is_finite():
        raise ValueError("Decimal value must be finite.")
    return dec


def quantize_money(value: Decimal) -> Decimal:
    """Round a monetary Decimal to 2 decimal places using ROUND_HALF_UP."""
    return value.quantize(TWO_PLACES, rounding=ROUND_HALF_UP)


def quantize_unit(value: Decimal) -> Decimal:
    """Round an energy/unit-cost Decimal to 4 decimal places using ROUND_HALF_UP."""
    return value.quantize(FOUR_PLACES, rounding=ROUND_HALF_UP)


def _prepare_value(value: Any) -> Any:
    if isinstance(value, Decimal):
        return Decimal128(value)
    if isinstance(value, datetime):
        return ensure_utc(value)
    if isinstance(value, Mapping):
        return {k: _prepare_value(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_prepare_value(item) for item in value]
    return value


def prepare_mongo_doc(doc: Mapping[str, Any]) -> dict[str, Any]:
    """Recursively convert Python Decimals -> Decimal128 and datetimes -> UTC for MongoDB writes."""
    return {k: _prepare_value(v) for k, v in doc.items()}


def _serialize_value(value: Any) -> Any:
    if isinstance(value, ObjectId):
        return str(value)
    if isinstance(value, Decimal128):
        return value.to_decimal()
    if isinstance(value, datetime):
        return ensure_utc(value)
    if isinstance(value, Mapping):
        return {k: _serialize_value(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_serialize_value(item) for item in value]
    return value


def serialize_mongo_doc(doc: Mapping[str, Any]) -> dict[str, Any]:
    """Recursively convert MongoDB BSON types (ObjectId, Decimal128, datetime) into Pydantic-friendly Python types.

    Maps top-level `_id` to `id` when present.
    """
    result: dict[str, Any] = {}
    for key, value in doc.items():
        if key == "_id":
            result["id"] = object_id_to_str(value) if isinstance(value, (ObjectId, str)) else str(value)
        else:
            result[key] = _serialize_value(value)
    return result
