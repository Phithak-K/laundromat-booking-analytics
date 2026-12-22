"""Accounting CSV export service (UTF-8 BOM for Thai Excel, exact Decimal precision).

Exports:
  1. `cycle-logs.csv`: Granular per-cycle ledger from `machine_cycle_logs`
  2. `monthly-summary.csv`: Monthly P&L summary joining `machine_cycle_logs` + `maintenance_logs`
  3. `maintenance-logs.csv`: Service & drum-cleaning ledger from `maintenance_logs`

Security & precision guarantees:
  - Prepends UTF-8 BOM (`\\ufeff`) so Microsoft Excel opens Thai strings cleanly.
  - Neutralizes CSV formula injection (`=`, `+`, `-`, `@`, tab, CR prefixes on text cells).
  - Computes all totals using Python `decimal.Decimal` (zero binary float drift).
"""

from __future__ import annotations

import csv
from datetime import datetime, timedelta
from decimal import Decimal
import io
from typing import Any

from pymongo import DESCENDING
from pymongo.asynchronous.database import AsyncDatabase

from app.db import CYCLE_LOGS_COLLECTION, MAINTENANCE_LOGS_COLLECTION
from app.schemas import CycleSource, MachineType, WaterTemperature
from app.services.settings_service import BANGKOK_TZ
from app.utils.serializers import (
    decimal128_to_decimal,
    ensure_utc,
    quantize_money,
    quantize_unit,
    str_to_object_id,
    utc_now,
)

UTF8_BOM = "\ufeff"
FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


def sanitize_csv_text(value: Any) -> str:
    """Escape text cells that could be interpreted as spreadsheet formulas in Excel."""
    if value is None:
        return ""
    text = str(value)
    if text and text[0] in FORMULA_PREFIXES:
        return f"'{text}"
    return text


def _format_ict(dt: datetime | None) -> str:
    if dt is None:
        return ""
    return ensure_utc(dt).astimezone(BANGKOK_TZ).strftime("%Y-%m-%d %H:%M:%S")


def _dec_money(val: Any) -> Decimal:
    if val is None:
        return Decimal("0.00")
    if isinstance(val, float):
        return quantize_money(Decimal(str(round(val, 4))))
    return quantize_money(decimal128_to_decimal(val))


def _dec_unit(val: Any) -> Decimal:
    if val is None:
        return Decimal("0.0000")
    if isinstance(val, float):
        return quantize_unit(Decimal(str(round(val, 6))))
    return quantize_unit(decimal128_to_decimal(val))


def _to_csv_bytes(headers: list[str], rows: list[list[str]]) -> bytes:
    buffer = io.StringIO()
    buffer.write(UTF8_BOM)
    writer = csv.writer(buffer, lineterminator="\r\n")
    writer.writerow(headers)
    writer.writerows(rows)
    return buffer.getvalue().encode("utf-8")


async def export_cycle_logs_csv(
    db: AsyncDatabase[dict[str, Any]],
    *,
    days: int | None = None,
    source: CycleSource | None = None,
    limit: int = 5000,
) -> tuple[bytes, str]:
    """Export `machine_cycle_logs` rows + Decimal TOTAL row as UTF-8 BOM CSV bytes."""
    now = utc_now()
    query: dict[str, Any] = {}
    if days is not None:
        query["completed_at"] = {"$gte": now - timedelta(days=days)}
    if source is not None:
        query["source"] = source.value

    docs = (
        await db[CYCLE_LOGS_COLLECTION]
        .find(query)
        .sort("completed_at", DESCENDING)
        .limit(limit)
        .to_list(length=limit)
    )

    headers = [
        "started_at_ict",
        "completed_at_ict",
        "machine_code",
        "machine_type",
        "capacity_kg",
        "cycle_number",
        "source",
        "timing_mode",
        "water_temp",
        "weather_condition",
        "tariff_applied",
        "payment_method",
        "amount_inserted_thb",
        "change_returned_thb",
        "revenue_thb",
        "energy_kwh",
        "electricity_cost_thb",
        "water_cost_thb",
        "total_utility_cost_thb",
        "gross_margin_thb",
    ]

    rows: list[list[str]] = []
    tot_inserted = Decimal("0.00")
    tot_change = Decimal("0.00")
    tot_rev = Decimal("0.00")
    tot_kwh = Decimal("0.0000")
    tot_elec = Decimal("0.00")
    tot_water = Decimal("0.00")
    tot_util = Decimal("0.00")
    tot_margin = Decimal("0.00")

    for doc in docs:
        rev = _dec_money(doc.get("revenue_thb"))
        inserted = (
            _dec_money(doc["amount_inserted_thb"])
            if doc.get("amount_inserted_thb") is not None
            else rev
        )
        change = _dec_money(doc.get("change_returned_thb"))
        kwh = _dec_unit(doc.get("energy_kwh"))
        elec = _dec_money(doc.get("electricity_cost_thb"))
        water = _dec_money(doc.get("water_cost_thb"))
        util = _dec_money(doc.get("total_utility_cost_thb"))
        margin = _dec_money(doc.get("gross_margin_thb"))

        tot_inserted += inserted
        tot_change += change
        tot_rev += rev
        tot_kwh += kwh
        tot_elec += elec
        tot_water += water
        tot_util += util
        tot_margin += margin

        rows.append(
            [
                _format_ict(doc.get("started_at")),
                _format_ict(doc.get("completed_at")),
                sanitize_csv_text(doc.get("machine_code", "")),
                sanitize_csv_text(doc.get("machine_type", "")),
                str(int(doc.get("capacity_kg", 0))),
                str(int(doc.get("cycle_number", 0))),
                sanitize_csv_text(doc.get("source", "")),
                sanitize_csv_text(doc.get("timing_mode", "")),
                sanitize_csv_text(doc.get("water_temp", "")),
                sanitize_csv_text(doc.get("weather_condition", "")),
                sanitize_csv_text(doc.get("tariff_applied", "")),
                sanitize_csv_text(doc.get("payment_method", "COIN")),
                f"{inserted:.2f}",
                f"{change:.2f}",
                f"{rev:.2f}",
                f"{kwh:.4f}",
                f"{elec:.2f}",
                f"{water:.2f}",
                f"{util:.2f}",
                f"{margin:.2f}",
            ]
        )

    rows.append(
        [
            "TOTAL",
            f"{len(docs)} cycles",
            "",
            "",
            "",
            "",
            source.value if source else "ALL",
            "",
            "",
            "",
            "",
            "",
            f"{quantize_money(tot_inserted):.2f}",
            f"{quantize_money(tot_change):.2f}",
            f"{quantize_money(tot_rev):.2f}",
            f"{quantize_unit(tot_kwh):.4f}",
            f"{quantize_money(tot_elec):.2f}",
            f"{quantize_money(tot_water):.2f}",
            f"{quantize_money(tot_util):.2f}",
            f"{quantize_money(tot_margin):.2f}",
        ]
    )

    stamp = now.astimezone(BANGKOK_TZ).strftime("%Y%m%d")
    suffix = f"-{days}d" if days is not None else "-all"
    filename = f"spinflow-cycle-logs{suffix}-{stamp}.csv"
    return _to_csv_bytes(headers, rows), filename


async def export_monthly_summary_csv(
    db: AsyncDatabase[dict[str, Any]],
    *,
    months: int = 12,
) -> tuple[bytes, str]:
    """Export monthly revenue, utility costs, maintenance costs, and net operating margin CSV."""
    now = utc_now()
    since_utc = now - timedelta(days=months * 31)

    cycle_docs = (
        await db[CYCLE_LOGS_COLLECTION]
        .find({"completed_at": {"$gte": since_utc}})
        .to_list(length=50000)
    )
    maint_docs = (
        await db[MAINTENANCE_LOGS_COLLECTION]
        .find({"performed_at": {"$gte": since_utc}})
        .to_list(length=5000)
    )

    buckets: dict[str, dict[str, Any]] = {}

    def _ensure_month(month_key: str) -> dict[str, Any]:
        if month_key not in buckets:
            buckets[month_key] = {
                "total_cycles": 0,
                "washer_cycles": 0,
                "dryer_cycles": 0,
                "booking_cycles": 0,
                "simulator_cycles": 0,
                "synthetic_cycles": 0,
                "cold_cycles": 0,
                "warm_cycles": 0,
                "hot_cycles": 0,
                "total_kwh": Decimal("0.0000"),
                "gross_revenue_thb": Decimal("0.00"),
                "electricity_cost_thb": Decimal("0.00"),
                "water_cost_thb": Decimal("0.00"),
                "total_utility_cost_thb": Decimal("0.00"),
                "maintenance_events": 0,
                "maintenance_cost_thb": Decimal("0.00"),
            }
        return buckets[month_key]

    for doc in cycle_docs:
        dt = doc.get("started_at") or doc.get("completed_at") or now
        month_key = ensure_utc(dt).astimezone(BANGKOK_TZ).strftime("%Y-%m")
        b = _ensure_month(month_key)
        b["total_cycles"] += 1
        if doc.get("machine_type") == MachineType.DRYER.value:
            b["dryer_cycles"] += 1
        else:
            b["washer_cycles"] += 1

        src = doc.get("source")
        if src == CycleSource.BOOKING.value:
            b["booking_cycles"] += 1
        elif src == CycleSource.SIMULATOR.value:
            b["simulator_cycles"] += 1
        else:
            b["synthetic_cycles"] += 1

        temp = doc.get("water_temp")
        if temp == WaterTemperature.HOT.value:
            b["hot_cycles"] += 1
        elif temp == WaterTemperature.WARM.value:
            b["warm_cycles"] += 1
        else:
            b["cold_cycles"] += 1

        b["total_kwh"] += _dec_unit(doc.get("energy_kwh"))
        b["gross_revenue_thb"] += _dec_money(doc.get("revenue_thb"))
        b["electricity_cost_thb"] += _dec_money(doc.get("electricity_cost_thb"))
        b["water_cost_thb"] += _dec_money(doc.get("water_cost_thb"))
        b["total_utility_cost_thb"] += _dec_money(doc.get("total_utility_cost_thb"))

    for mdoc in maint_docs:
        dt = mdoc.get("performed_at") or now
        month_key = ensure_utc(dt).astimezone(BANGKOK_TZ).strftime("%Y-%m")
        b = _ensure_month(month_key)
        b["maintenance_events"] += 1
        b["maintenance_cost_thb"] += _dec_money(mdoc.get("cost_thb"))

    headers = [
        "month",
        "total_cycles",
        "washer_cycles",
        "dryer_cycles",
        "booking_cycles",
        "simulator_cycles",
        "synthetic_cycles",
        "cold_cycles",
        "warm_cycles",
        "hot_cycles",
        "total_kwh",
        "gross_revenue_thb",
        "electricity_cost_thb",
        "water_cost_thb",
        "total_utility_cost_thb",
        "gross_margin_thb",
        "maintenance_events",
        "maintenance_cost_thb",
        "net_operating_margin_thb",
    ]

    rows: list[list[str]] = []
    tot_cycles = 0
    tot_washers = 0
    tot_dryers = 0
    tot_book = 0
    tot_sim = 0
    tot_syn = 0
    tot_cold = 0
    tot_warm = 0
    tot_hot = 0
    tot_kwh = Decimal("0.0000")
    tot_rev = Decimal("0.00")
    tot_elec = Decimal("0.00")
    tot_water = Decimal("0.00")
    tot_util = Decimal("0.00")
    tot_gross_margin = Decimal("0.00")
    tot_maint_events = 0
    tot_maint_cost = Decimal("0.00")
    tot_net = Decimal("0.00")

    for month_key in sorted(buckets.keys()):
        b = buckets[month_key]
        gross_margin = quantize_money(b["gross_revenue_thb"] - b["total_utility_cost_thb"])
        net_margin = quantize_money(gross_margin - b["maintenance_cost_thb"])

        tot_cycles += b["total_cycles"]
        tot_washers += b["washer_cycles"]
        tot_dryers += b["dryer_cycles"]
        tot_book += b["booking_cycles"]
        tot_sim += b["simulator_cycles"]
        tot_syn += b["synthetic_cycles"]
        tot_cold += b["cold_cycles"]
        tot_warm += b["warm_cycles"]
        tot_hot += b["hot_cycles"]
        tot_kwh += b["total_kwh"]
        tot_rev += b["gross_revenue_thb"]
        tot_elec += b["electricity_cost_thb"]
        tot_water += b["water_cost_thb"]
        tot_util += b["total_utility_cost_thb"]
        tot_gross_margin += gross_margin
        tot_maint_events += b["maintenance_events"]
        tot_maint_cost += b["maintenance_cost_thb"]
        tot_net += net_margin

        rows.append(
            [
                month_key,
                str(b["total_cycles"]),
                str(b["washer_cycles"]),
                str(b["dryer_cycles"]),
                str(b["booking_cycles"]),
                str(b["simulator_cycles"]),
                str(b["synthetic_cycles"]),
                str(b["cold_cycles"]),
                str(b["warm_cycles"]),
                str(b["hot_cycles"]),
                f"{quantize_unit(b['total_kwh']):.4f}",
                f"{quantize_money(b['gross_revenue_thb']):.2f}",
                f"{quantize_money(b['electricity_cost_thb']):.2f}",
                f"{quantize_money(b['water_cost_thb']):.2f}",
                f"{quantize_money(b['total_utility_cost_thb']):.2f}",
                f"{gross_margin:.2f}",
                str(b["maintenance_events"]),
                f"{quantize_money(b['maintenance_cost_thb']):.2f}",
                f"{net_margin:.2f}",
            ]
        )

    rows.append(
        [
            "TOTAL",
            str(tot_cycles),
            str(tot_washers),
            str(tot_dryers),
            str(tot_book),
            str(tot_sim),
            str(tot_syn),
            str(tot_cold),
            str(tot_warm),
            str(tot_hot),
            f"{quantize_unit(tot_kwh):.4f}",
            f"{quantize_money(tot_rev):.2f}",
            f"{quantize_money(tot_elec):.2f}",
            f"{quantize_money(tot_water):.2f}",
            f"{quantize_money(tot_util):.2f}",
            f"{quantize_money(tot_gross_margin):.2f}",
            str(tot_maint_events),
            f"{quantize_money(tot_maint_cost):.2f}",
            f"{quantize_money(tot_net):.2f}",
        ]
    )

    stamp = now.astimezone(BANGKOK_TZ).strftime("%Y%m%d")
    filename = f"spinflow-monthly-summary-{stamp}.csv"
    return _to_csv_bytes(headers, rows), filename


async def export_maintenance_logs_csv(
    db: AsyncDatabase[dict[str, Any]],
    *,
    machine_id: str | None = None,
    limit: int = 2000,
) -> tuple[bytes, str]:
    """Export `maintenance_logs` rows + Decimal TOTAL row as UTF-8 BOM CSV bytes."""
    now = utc_now()
    query: dict[str, Any] = {}
    if machine_id is not None:
        query["machine_id"] = str_to_object_id(machine_id)

    docs = (
        await db[MAINTENANCE_LOGS_COLLECTION]
        .find(query)
        .sort("performed_at", DESCENDING)
        .limit(limit)
        .to_list(length=limit)
    )

    headers = [
        "performed_at_ict",
        "machine_code",
        "machine_type",
        "maintenance_type",
        "performed_by",
        "cycles_at_maintenance",
        "cycles_since_previous",
        "counter_reset",
        "next_threshold_cycles",
        "cost_thb",
        "notes",
    ]

    rows: list[list[str]] = []
    tot_cost = Decimal("0.00")

    for doc in docs:
        cost = _dec_money(doc.get("cost_thb"))
        tot_cost += cost
        rows.append(
            [
                _format_ict(doc.get("performed_at")),
                sanitize_csv_text(doc.get("machine_code", "")),
                sanitize_csv_text(doc.get("machine_type", "")),
                sanitize_csv_text(doc.get("maintenance_type", "")),
                sanitize_csv_text(doc.get("performed_by", "")),
                str(int(doc.get("cycles_at_maintenance", 0))),
                str(int(doc.get("cycles_since_previous", 0))),
                "YES" if doc.get("counter_reset", False) else "NO",
                str(int(doc.get("next_threshold_cycles", 200))),
                f"{cost:.2f}",
                sanitize_csv_text(doc.get("notes", "")),
            ]
        )

    rows.append(
        [
            "TOTAL",
            f"{len(docs)} records",
            "",
            "",
            "",
            "",
            "",
            "",
            "",
            f"{quantize_money(tot_cost):.2f}",
            "",
        ]
    )

    stamp = now.astimezone(BANGKOK_TZ).strftime("%Y%m%d")
    filename = f"spinflow-maintenance-logs-{stamp}.csv"
    return _to_csv_bytes(headers, rows), filename
