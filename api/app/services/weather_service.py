"""Live OpenWeatherMap weather integration backed by Redis TTL cache.

Fetches current weather from OpenWeatherMap Current Weather 2.5 API and caches the
result in Redis (`weather:current:{lat}:{lon}`, default TTL 15 minutes) to showcase
NoSQL caching and avoid external API latency/quota burn on every booking or wash cycle.
Falls back gracefully to `SUNNY` when `OPENWEATHER_API_KEY` is unset or offline.
"""

from __future__ import annotations

import json
import logging
from typing import Any

import httpx
import redis.asyncio as aioredis

from app.config import Settings, get_settings
from app.schemas import LiveWeatherOut, WeatherCondition
from app.utils.serializers import utc_now

logger = logging.getLogger(__name__)

OPENWEATHER_ENDPOINT = "https://api.openweathermap.org/data/2.5/weather"


def map_openweather_code(weather_code: int, rain_1h_mm: float = 0.0) -> WeatherCondition:
    """Map OpenWeatherMap condition ID + rainfall into SpinFlow's 3 domain buckets."""
    if rain_1h_mm > 0.0 or (200 <= weather_code < 600):
        return WeatherCondition.RAINY
    if weather_code in (800, 801):
        return WeatherCondition.SUNNY
    return WeatherCondition.CLOUDY


def _cache_key(lat: float, lon: float) -> str:
    return f"weather:current:{lat:.4f}:{lon:.4f}"


async def get_current_weather(
    redis_client: aioredis.Redis | None = None,
    *,
    settings: Settings | None = None,
    force_refresh: bool = False,
) -> LiveWeatherOut:
    """Return live weather from Redis cache or OpenWeatherMap API with safe fallback."""
    cfg = settings or get_settings()
    key = _cache_key(cfg.weather_lat, cfg.weather_lon)

    # 1) Try Redis TTL cache first unless force_refresh is requested
    if redis_client is not None and not force_refresh:
        try:
            raw_cached = await redis_client.get(key)
            if raw_cached:
                parsed = json.loads(raw_cached)
                parsed["cached"] = True
                return LiveWeatherOut.model_validate(parsed)
        except Exception as exc:  # noqa: BLE001
            logger.warning("Redis weather cache read skipped: %s", exc)

    # 2) Fallback when API key is not configured (e.g. CI tests)
    if not cfg.openweather_api_key.strip():
        return LiveWeatherOut(
            weather_condition=WeatherCondition.SUNNY,
            city=cfg.weather_city,
            description="โหมดออฟไลน์ (ไม่ได้ตั้งค่า OPENWEATHER_API_KEY)",
            temp_c=31.0,
            humidity_pct=65,
            rain_1h_mm=0.0,
            weather_code=800,
            source="fallback",
            cached=False,
            fetched_at=utc_now(),
        )

    # 3) Fetch live from OpenWeatherMap
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            resp = await client.get(
                OPENWEATHER_ENDPOINT,
                params={
                    "lat": cfg.weather_lat,
                    "lon": cfg.weather_lon,
                    "appid": cfg.openweather_api_key.strip(),
                    "units": "metric",
                    "lang": "th",
                },
            )
            resp.raise_for_status()
            data: dict[str, Any] = resp.json()

        weather_list = data.get("weather") or [{}]
        primary_weather = weather_list[0] if isinstance(weather_list, list) and weather_list else {}
        code = int(primary_weather.get("id", 800))
        description = str(primary_weather.get("description") or "ท้องฟ้าแจ่มใส")
        main_block = data.get("main") or {}
        temp_c = round(float(main_block.get("temp", 31.0)), 1)
        humidity_pct = int(main_block.get("humidity", 65))
        rain_block = data.get("rain") or {}
        rain_1h_mm = round(float(rain_block.get("1h", 0.0)), 2)
        city_name = str(data.get("name") or cfg.weather_city)

        result = LiveWeatherOut(
            weather_condition=map_openweather_code(code, rain_1h_mm),
            city=city_name,
            description=description,
            temp_c=temp_c,
            humidity_pct=humidity_pct,
            rain_1h_mm=rain_1h_mm,
            weather_code=code,
            source="openweather",
            cached=False,
            fetched_at=utc_now(),
        )

        # Store in Redis with configured TTL (default 15 minutes)
        if redis_client is not None:
            try:
                await redis_client.set(
                    key,
                    result.model_dump_json(),
                    ex=max(60, cfg.weather_cache_ttl_seconds),
                )
            except Exception as exc:  # noqa: BLE001
                logger.warning("Redis weather cache write failed: %s", exc)

        return result
    except Exception as exc:  # noqa: BLE001
        logger.warning("OpenWeatherMap request failed (%s); returning fallback weather.", exc)
        return LiveWeatherOut(
            weather_condition=WeatherCondition.SUNNY,
            city=cfg.weather_city,
            description="ไม่สามารถเชื่อมต่อ OpenWeather ชั่วคราว",
            temp_c=31.0,
            humidity_pct=65,
            rain_1h_mm=0.0,
            weather_code=800,
            source="fallback",
            cached=False,
            fetched_at=utc_now(),
        )
