"""Non-blocking SMTP email notification service branded for SpinFlow Smart Laundromat.

Supports:
  - Implicit SSL on port 465 (`smtplib.SMTP_SSL`) and STARTTLS on port 587 (`smtplib.SMTP`).
  - Asynchronous execution via `asyncio.to_thread` + fire-and-forget scheduling so SMTP
    latency never slows down booking/simulator API responses.
  - Safe no-op when `MAIL_ENABLED=false` or SMTP credentials are absent (CI/offline tests).
"""

from __future__ import annotations

import asyncio
from datetime import datetime
from email.header import Header
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from email.utils import formataddr
import html
import logging
import smtplib
import ssl
from typing import Any

from pymongo.asynchronous.database import AsyncDatabase

from app.config import Settings, get_settings
from app.db import USERS_COLLECTION
from app.services.settings_service import BANGKOK_TZ
from app.utils.serializers import ensure_utc

logger = logging.getLogger(__name__)


async def should_notify_email(
    db: AsyncDatabase[dict[str, Any]],
    to_email: str | None,
) -> bool:
    """Return False when recipient is missing or opted out via `users.email_notifications_enabled`."""
    if not to_email or not to_email.strip():
        return False
    normalized = to_email.strip().lower()
    try:
        user_doc = await db[USERS_COLLECTION].find_one({"email": normalized})
    except Exception as exc:  # noqa: BLE001
        logger.warning("Email opt-out lookup skipped for %s (%s)", normalized, exc)
        return True
    if user_doc is not None and user_doc.get("email_notifications_enabled") is False:
        return False
    return True


def escape_html(value: object) -> str:
    """HTML-escape user-supplied or dynamic text before interpolating into email HTML."""
    return html.escape(str(value), quote=True)


def _fmt_bkk(dt: datetime | None) -> str:
    if dt is None:
        return "—"
    local = ensure_utc(dt).astimezone(BANGKOK_TZ)
    return local.strftime("%d/%m/%Y %H:%M:%S น. (ICT)")


def build_branded_html(title: str, badge: str, body_lines: list[str], highlight: str | None = None) -> str:
    """Build SpinFlow branded HTML email; callers must pass pre-escaped values inside `body_lines`."""
    safe_title = escape_html(title)
    safe_badge = escape_html(badge)
    rows = "".join(
        f'<p style="margin:0 0 10px 0;color:#cbd5e1;font-size:14px;line-height:1.6;">{line}</p>'
        for line in body_lines
    )
    highlight_html = (
        f'<div style="margin:16px 0;padding:14px 18px;border-radius:12px;'
        f'background:#111827;border:1px solid #22d3ee;color:#67e8f9;'
        f'font-family:monospace;font-size:16px;font-weight:700;text-align:center;">{escape_html(highlight)}</div>'
        if highlight
        else ""
    )
    return f"""<!DOCTYPE html>
<html lang="th">
<body style="margin:0;padding:24px;background:#09090f;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Noto Sans Thai',sans-serif;">
  <div style="max-width:540px;margin:0 auto;background:#111525;border:1px solid #24304a;border-radius:16px;overflow:hidden;">
    <div style="padding:18px 24px;background:linear-gradient(90deg,#0891b2,#4f46e5);">
      <div style="font-size:11px;font-weight:700;letter-spacing:1.2px;color:#e0f2fe;text-transform:uppercase;">
        SpinFlow Smart Laundromat · {safe_badge}
      </div>
      <h1 style="margin:6px 0 0 0;font-size:20px;color:#ffffff;">{safe_title}</h1>
    </div>
    <div style="padding:22px 24px;">
      {rows}
      {highlight_html}
      <hr style="border:none;border-top:1px solid #1e293b;margin:18px 0;" />
      <p style="margin:0;font-size:12px;color:#64748b;">
        อีเมลอัตโนมัติจากระบบจัดการร้านสะดวกซัก SpinFlow Smart Laundromat (ไม่มีค่าปรับล่วงเวลา — Graceful Turnover)
      </p>
    </div>
  </div>
</body>
</html>"""


def _send_smtp_sync(
    *,
    settings: Settings,
    to_email: str,
    subject: str,
    plain_text: str,
    html_body: str,
) -> tuple[bool, str]:
    """Blocking SMTP send executed inside a background worker thread."""
    if not settings.mail_enabled:
        return False, "mail_disabled"
    if not settings.mail_username or not settings.mail_password:
        return False, "missing_credentials"

    from_addr = settings.mail_from_address.strip() or settings.mail_username.strip()
    from_name = settings.mail_from_name.strip() or "SpinFlow Smart Laundromat"

    msg = MIMEMultipart("alternative")
    msg["Subject"] = str(Header(subject, "utf-8"))
    msg["From"] = formataddr((str(Header(from_name, "utf-8")), from_addr))
    msg["To"] = to_email
    msg.attach(MIMEText(plain_text, "plain", "utf-8"))
    msg.attach(MIMEText(html_body, "html", "utf-8"))

    context = ssl.create_default_context()
    try:
        if settings.mail_port == 465:
            with smtplib.SMTP_SSL(settings.mail_host, settings.mail_port, timeout=12, context=context) as server:
                server.login(settings.mail_username, settings.mail_password)
                server.sendmail(from_addr, [to_email], msg.as_string())
        else:
            with smtplib.SMTP(settings.mail_host, settings.mail_port, timeout=12) as server:
                server.ehlo()
                if settings.mail_encryption.lower() in {"tls", "starttls"}:
                    server.starttls(context=context)
                    server.ehlo()
                server.login(settings.mail_username, settings.mail_password)
                server.sendmail(from_addr, [to_email], msg.as_string())
        logger.info("Sent SpinFlow email '%s' to %s", subject, to_email)
        return True, "sent"
    except Exception as exc:  # noqa: BLE001
        logger.warning("SMTP send failed for %s (%s)", to_email, exc)
        return False, str(exc)


async def send_email(
    *,
    to_email: str,
    subject: str,
    plain_text: str,
    html_body: str,
    settings: Settings | None = None,
) -> tuple[bool, str]:
    """Send an email asynchronously using a worker thread."""
    cfg = settings or get_settings()
    return await asyncio.to_thread(
        _send_smtp_sync,
        settings=cfg,
        to_email=to_email,
        subject=subject,
        plain_text=plain_text,
        html_body=html_body,
    )


def dispatch_email_background(
    *,
    to_email: str | None,
    subject: str,
    plain_text: str,
    html_body: str,
) -> None:
    """Schedule a non-blocking email delivery task without delaying the HTTP response."""
    if not to_email:
        return
    cfg = get_settings()
    if not cfg.mail_enabled or not cfg.mail_username or not cfg.mail_password:
        return

    async def _runner() -> None:
        await send_email(
            to_email=to_email,
            subject=subject,
            plain_text=plain_text,
            html_body=html_body,
            settings=cfg,
        )

    try:
        asyncio.create_task(_runner(), name="spinflow-smtp-notify")
    except RuntimeError:
        # No active event loop (e.g. synchronous test context)
        pass


def notify_welcome(*, to_email: str, display_name: str) -> None:
    subject = "[SpinFlow] ยินดีต้อนรับสู่ระบบจองคิวซักผ้าอัจฉริยะ"
    safe_name = escape_html(display_name)
    lines = [
        f"สวัสดีคุณ <strong>{safe_name}</strong>,",
        "บัญชี SpinFlow Smart Laundromat ของคุณพร้อมใช้งานแล้ว",
        "ทุกครั้งที่คุณจองคิว เริ่มซัก ซักเสร็จ หรือเมื่อผ้าถูกย้ายเข้าช่องพัก (พร้อมรหัส PIN 4 หลัก) ระบบจะแจ้งเตือนมายังอีเมลนี้ทันทีครับ",
    ]
    plain = f"สวัสดีคุณ {display_name} บัญชี SpinFlow พร้อมใช้งานและเปิดรับแจ้งเตือนอีเมลแล้ว"
    dispatch_email_background(
        to_email=to_email,
        subject=subject,
        plain_text=plain,
        html_body=build_branded_html("สมัครสมาชิกสำเร็จ!", "WELCOME", lines, highlight=to_email),
    )


def notify_booking_reserved(
    *,
    to_email: str | None,
    customer_alias: str,
    booking_code: str,
    machine_code: str,
    water_temp: str,
    total_thb: str,
    hold_expires_at: datetime | None,
    booking_mode: str = "IMMEDIATE",
    wash_start_at: datetime | None = None,
    wash_end_at: datetime | None = None,
    pickup_scheduled_at: datetime | None = None,
    auto_hold_after_wash: bool = False,
) -> None:
    safe_alias = escape_html(customer_alias)
    safe_machine = escape_html(machine_code)
    safe_temp = escape_html(water_temp)
    safe_total = escape_html(total_thb)

    if booking_mode == "SCHEDULED" and wash_start_at is not None and wash_end_at is not None:
        start_txt = _fmt_bkk(wash_start_at)
        end_txt = _fmt_bkk(wash_end_at)
        pickup_txt = _fmt_bkk(pickup_scheduled_at or wash_end_at)
        subject = f"[SpinFlow] ยืนยันจองล่วงหน้า {booking_code} — ตู้ {machine_code} ({start_txt})"
        lines = [
            f"สวัสดีคุณ <strong>{safe_alias}</strong>,",
            f"ระบบบันทึกคิวจองล่วงหน้าสำหรับตู้ <strong>{safe_machine}</strong> (อุณหภูมิ <strong>{safe_temp}</strong>) เรียบร้อยแล้ว",
            f"ช่วงเวลาซัก/อบ: <strong>{escape_html(start_txt)} → {escape_html(end_txt)}</strong>",
            f"เวลานัดรับผ้า: <strong>{escape_html(pickup_txt)}</strong>",
            f"ยอดค่าบริการ: <strong>฿{safe_total}</strong> (ไม่มีค่าปรับล่วงเวลา)",
        ]
        if auto_hold_after_wash:
            lines.append(
                "หมายเหตุ: เนื่องจากเวลานัดรับผ้าห่างจากเวลาซักเสร็จเกิน 15 นาที เมื่อซักเสร็จพนักงานจะช่วยย้ายผ้าพักไว้ในตะกร้า/ตู้ล็อกเกอร์ให้ฟรี และส่งแจ้งเตือนช่องพัก/PIN ทางอีเมลนี้ทันทีครับ"
            )
        plain = (
            f"จองล่วงหน้า {booking_code} ตู้ {machine_code} ({water_temp}) ซัก {start_txt} - {end_txt} "
            f"นัดรับผ้า {pickup_txt} ยอด ฿{total_thb}"
        )
        dispatch_email_background(
            to_email=to_email,
            subject=subject,
            plain_text=plain,
            html_body=build_branded_html(
                "ยืนยันคิวจองเวลาล่วงหน้าสำเร็จ!",
                "SCHEDULED BOOKING",
                lines,
                highlight=f"{booking_code} · {machine_code} · นัดรับ {pickup_txt}",
            ),
        )
        return

    subject = f"[SpinFlow] ยืนยันจองคิว {booking_code} — ตู้ {machine_code} (ล็อก 5 นาที)"
    exp_text = _fmt_bkk(hold_expires_at)
    lines = [
        f"สวัสดีคุณ <strong>{safe_alias}</strong>,",
        f"ระบบล็อกเครื่อง <strong>{safe_machine}</strong> (อุณหภูมิ <strong>{safe_temp}</strong>) ให้คุณเรียบร้อยแล้ว",
        f"ยอดค่าบริการ: <strong>฿{safe_total}</strong> (ไม่มีค่าปรับล่วงเวลา)",
        f"กรุณากด <strong>Check-in หน้าร้านก่อน {escape_html(exp_text)}</strong> มิฉะนั้นระบบจะปล่อยคิวอัตโนมัติ",
    ]
    plain = f"จองคิว {booking_code} ตู้ {machine_code} ({water_temp}) ยอด ฿{total_thb} กรุณา Check-in ก่อน {exp_text}"
    dispatch_email_background(
        to_email=to_email,
        subject=subject,
        plain_text=plain,
        html_body=build_branded_html(
            "จองคิวสำเร็จ — กรุณา Check-in ภายใน 5 นาที",
            "BOOKING RESERVED",
            lines,
            highlight=f"{booking_code} · {machine_code} · ฿{total_thb}",
        ),
    )


def notify_wash_started(
    *,
    to_email: str | None,
    customer_alias: str,
    booking_code: str,
    machine_code: str,
    water_temp: str,
    estimated_finish_at: datetime | None = None,
) -> None:
    subject = f"[SpinFlow] เริ่มทำงานแล้ว — ตู้ {machine_code} ({booking_code})"
    finish_text = _fmt_bkk(estimated_finish_at) if estimated_finish_at else "ตามรอบการทำงานของเครื่อง"
    lines = [
        f"สวัสดีคุณ <strong>{escape_html(customer_alias)}</strong>,",
        f"เครื่อง <strong>{escape_html(machine_code)}</strong> (โหมด <strong>{escape_html(water_temp)}</strong>) เริ่มปั่นแล้วครับ",
        f"เวลาคาดว่าจะเสร็จ: <strong>{escape_html(finish_text)}</strong>",
        "เมื่อซัก/อบเสร็จ ระบบจะส่งอีเมลแจ้งเตือนอีกครั้งทันทีครับ",
    ]
    plain = f"เครื่อง {machine_code} ({booking_code}) เริ่มทำงานแล้ว คาดว่าจะเสร็จ: {finish_text}"
    dispatch_email_background(
        to_email=to_email,
        subject=subject,
        plain_text=plain,
        html_body=build_branded_html(
            f"เครื่อง {machine_code} กำลังทำงาน",
            "CYCLE RUNNING",
            lines,
            highlight=f"{machine_code} · เสร็จโดยประมาณ {finish_text}",
        ),
    )


def notify_wash_completed(
    *,
    to_email: str | None,
    customer_alias: str,
    booking_code: str,
    machine_code: str,
) -> None:
    subject = f"[SpinFlow] ซักเสร็จแล้ว! กรุณามารับผ้าที่ตู้ {machine_code} ({booking_code})"
    lines = [
        f"สวัสดีคุณ <strong>{escape_html(customer_alias)}</strong>,",
        f"ผ้าของคุณในตู้ <strong>{escape_html(machine_code)}</strong> (ตั๋ว {escape_html(booking_code)}) ซัก/อบเสร็จเรียบร้อยแล้ว!",
        "กรุณามารับผ้าและกดเปิดประตูเอาผ้าออกภายใน <strong>Grace Period 15 นาที</strong> (ไม่มีค่าปรับล่วงเวลา)",
        "หากยังไม่สะดวกมารับภายใน 15 นาที พนักงานอาจย้ายผ้าไปพักไว้ในตะกร้า/ตู้ล็อกเกอร์เพื่อคืนเครื่องให้คิวถัดไป และระบบจะส่งแจ้งเตือนตำแหน่งช่องพักให้ทันทีครับ",
    ]
    plain = f"ผ้าในตู้ {machine_code} ({booking_code}) ซักเสร็จแล้ว! กรุณามารับผ้าภายใน 15 นาที (ไม่มีค่าปรับ)"
    dispatch_email_background(
        to_email=to_email,
        subject=subject,
        plain_text=plain,
        html_body=build_branded_html(
            f"ผ้าในตู้ {machine_code} ซักเสร็จแล้ว!",
            "WASH COMPLETED",
            lines,
            highlight=f"รับผ้าที่ตู้ {machine_code} · Grace Period 15 นาที",
        ),
    )


def notify_moved_to_holding(
    *,
    to_email: str | None,
    customer_alias: str,
    booking_code: str,
    machine_code: str,
    slot_code: str,
    slot_type: str,
    zone: str,
    one_time_pin: str | None = None,
) -> None:
    subject = f"[SpinFlow] ย้ายผ้าจากตู้ {machine_code} ไปที่ช่อง {slot_code} ({slot_type})"
    lines = [
        f"สวัสดีคุณ <strong>{escape_html(customer_alias)}</strong>,",
        f"ผ้าจากตู้ <strong>{escape_html(machine_code)}</strong> (ตั๋ว {escape_html(booking_code)}) ถูกย้ายไปพักไว้อย่างปลอดภัยที่ <strong>ช่อง {escape_html(slot_code)} ({escape_html(slot_type)} · {escape_html(zone)})</strong> เพื่อให้ลูกค้าท่านอื่นใช้เครื่องต่อได้ (ไม่มีค่าปรับเพิ่มเติม)",
    ]
    highlight = f"ช่องพักผ้า: {slot_code} ({slot_type})"
    if slot_type == "LOCKER" and one_time_pin:
        lines.append(
            "คุณสามารถใช้รหัส <strong>PIN 4 หลักด้านล่าง</strong> เพื่อปลดล็อกตู้และรับผ้าคืนบนหน้า /book ได้ตลอด 24 ชั่วโมง:"
        )
        highlight = f"LOCKER {slot_code} · PIN: {one_time_pin}"
    plain = (
        f"ย้ายผ้าจากตู้ {machine_code} ไปที่ช่อง {slot_code} ({slot_type} - {zone})"
        + (f" รหัส PIN 4 หลัก: {one_time_pin}" if one_time_pin else "")
    )
    dispatch_email_background(
        to_email=to_email,
        subject=subject,
        plain_text=plain,
        html_body=build_branded_html(
            f"ผ้าย้ายไปพักที่ช่อง {slot_code} แล้ว",
            "GRACEFUL TURNOVER",
            lines,
            highlight=highlight,
        ),
    )


def notify_pickup_completed(
    *,
    to_email: str | None,
    customer_alias: str,
    booking_code: str,
    machine_code: str,
    total_thb: str,
) -> None:
    subject = f"[SpinFlow] ขอบคุณที่ใช้บริการ — ปิดงาน {booking_code} เรียบร้อย"
    lines = [
        f"สวัสดีคุณ <strong>{escape_html(customer_alias)}</strong>,",
        f"ระบบบันทึกการรับผ้าคืนจากเครื่อง <strong>{escape_html(machine_code)}</strong> (ตั๋ว {escape_html(booking_code)}) เสร็จสมบูรณ์แล้ว",
        f"ยอดค่าบริการรวม: <strong>฿{escape_html(total_thb)}</strong> — ขอบคุณที่ใช้บริการ SpinFlow Smart Laundromat ครับ!",
    ]
    plain = f"ปิดงาน {booking_code} ตู้ {machine_code} เรียบร้อย ยอดรวม ฿{total_thb} ขอบคุณที่ใช้บริการ SpinFlow"
    dispatch_email_background(
        to_email=to_email,
        subject=subject,
        plain_text=plain,
        html_body=build_branded_html(
            "รับผ้าคืนเรียบร้อยแล้ว",
            "COMPLETED",
            lines,
            highlight=f"{booking_code} · ฿{total_thb} · COMPLETED",
        ),
    )
