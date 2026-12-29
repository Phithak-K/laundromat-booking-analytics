# laundromat-booking-analytics (SpinFlow)

ระบบเว็บจัดการร้านสะดวกซักอัจฉริยะ (Smart Laundromat) ที่รวม **การจองคิวล็อกเวลา 5 นาที**, **ระบบคืนเครื่องแบบ Graceful Turnover (`BASKET` / `LOCKER`)**, **ตัวจำลองเครื่องซัก IoT (Auto-Cycle Telemetry Simulator)** และ **แดชบอร์ดวิเคราะห์ต้นทุนและพยากรณ์เชิงสถิติด้วย NoSQL** — พัฒนาด้วย **MongoDB 8 (Single-Node Replica Set + Time-Series + `$jsonSchema`)**, **Redis 7**, **FastAPI + PyMongo Native Async (`AsyncMongoClient`)** และ **Next.js (App Router + Strict TypeScript + Tailwind CSS)**

> **สถานะปัจจุบัน (Phase 1–3 Complete):** ระบบรันใช้งานได้ครบวงจรด้วย Docker Compose พร้อม **จองเวลาล่วงหน้าแยกเวลารับผ้า (`IMMEDIATE` / `SCHEDULED` + `wash_start_at` / `wash_end_at` / `pickup_scheduled_at` + กันช่วงเวลาซ้อนทับด้วย Redis Mutex + MongoDB Transaction + `idx_bookings_machine_schedule`)**, **Background Auto-Expiry Sweeper (`HOLD_SWEEP_INTERVAL_SECONDS=15`)** + **Startup Crash Recovery (`SYSTEM_RECOVERY`)**, **Maintenance Reset & ประวัติซ่อมบำรุง (`maintenance_logs` + Multi-Document Transaction รีเซ็ต `cycles_since_maintenance` โดยคงยอดสะสม `cycle_count` ตลอดอายุเครื่อง)**, **Export รายงานบัญชี CSV (`cycle-logs.csv`, `monthly-summary.csv`, `maintenance-logs.csv` แบบ UTF-8 BOM สำหรับ Excel ภาษาไทย + ป้องกัน CSV Formula Injection)**, **Audit Trail (`audit_logs` บันทึกอัตโนมัติสำหรับ Manual Override ปลดล็อกตู้ LOCKER, การเปลี่ยนค่าไฟ `FLAT`/`TOU`, ซ่อมบำรุง, แก้ไขสถานะเครื่อง, ยกเลิกคิวฝั่ง Owner และ System Crash Recovery)**, **Customer Login (MongoDB `users` + Redis Session Revocation + Redis Login/PIN Rate Limiting `429`)** + **แจ้งเตือนอีเมลอัตโนมัติ (SMTP + HTML Escaping + สวิตช์เปิด-ปิดเมล `email_notifications_enabled`)**, **Live OpenWeatherMap API + Redis 15-min Cache**, Atomic Booking Lock + Redis TTL 5 นาที, Multi-Document ACID Transactions สำหรับ `holding_slots` (`BASKET` / `LOCKER` + PBKDF2 PIN) พร้อมตัวจับเวลา Grace Period 15 นาทีบน `/owner`, อัตราค่าไฟ/น้ำแบบ 2-Tier (`FLAT` / `TOU`), MongoDB Change Streams ผ่าน WebSocket `/ws/live`, **Concurrent Multi-Machine Simulator** รองรับทั้ง **โหมดเดโม่เร็ว (~10 วิ)** และ **โหมดเวลาจริง (1–120 นาที ตรงกับนาฬิกาไทย ICT)** พร้อม **ช่องหยอดเหรียญ/ธนบัตร & QR PromptPay จริง (คำนวณเงินทอน `Decimal128`)** และ **ปุ่มเปิดประตูเอาผ้าออกรายตู้ (`POST /api/machines/{id}/unload`)**, **Immutable Cycle Ledger (`machine_cycle_logs`)** บันทึกรอบใช้งานสะสมและกำไรสุทธิต่อเครื่อง, ตัวสร้างข้อมูลพยากรณ์ย้อนหลัง **30/60/90 วัน** (รวมผลกระทบสภาพอากาศ `SUNNY`/`CLOUDY`/`RAINY`), **Owner Passcode Guard (`X-Owner-Passcode`) + Booking IDOR Guard**, ผังร้านแยกโซนซัก/อบพร้อมถังซัก SVG เบาสบาย (`prefers-reduced-motion`), `$facet` Aggregation Pipelines และ Baseline Statistical Forecast (Seasonal WMA ± 1 SD) ด้วย NumPy (มี 40 automated backend tests + `ruff` lint ผ่านครบ)

---

## ตัวอย่างหน้าจอระบบจริง (Live UI Screenshots)

### แดชบอร์ดเจ้าของร้าน (`/owner`) — Live Shop Floor, KPI Gross Margin, Holding Queue & Analytics
![SpinFlow Owner Operations & NoSQL Analytics](docs/screenshots/owner-dashboard.png)

### ตัวจำลองเครื่องซัก/อบหลายตู้พร้อมช่องหยอดเหรียญจริง (`/simulator`)
![SpinFlow Virtual IoT Machine Simulator](docs/screenshots/simulator-floor.png)

### หน้าจองคิวลูกค้า Mobile-First PWA (`/book`)
<p align="center">
  <img src="docs/screenshots/book-mobile.png" alt="SpinFlow Customer Queue & Booking Mobile-First" width="380" />
</p>

---

## สถาปัตยกรรมระบบ (System Architecture)

```mermaid
flowchart LR
    subgraph Client["ผู้ใช้งาน (Browser / PWA)"]
        Book["/book — หน้าจองคิวลูกค้า (Mobile-First)"]
        Owner["/owner — แดชบอร์ดเจ้าของร้าน"]
        Sim["/simulator — ตัวจำลองเครื่องซัก IoT"]
    end

    subgraph Web["web (Next.js App Router :3001 -> 3000)"]
        TypedAPI["src/lib/api.ts (Typed Fetch Client)"]
    end

    subgraph API["api (FastAPI + PyMongo Async :8001 -> 8000)"]
        Routes["REST Routers (/api/*)"]
        Services["Domain Services (Settings, Pricing, Booking, Holding, Simulator, Analytics)"]
        WSHub["WebSocket Hub (/ws/live)"]
    end

    subgraph NoSQL["ชั้นฐานข้อมูล NoSQL"]
        Mongo["MongoDB 8 Replica Set rs0 (:27018 -> 27017)\nDocuments + $jsonSchema + Time-Series + Change Streams"]
        Redis["Redis 7 (:6380 -> 6379)\nTTL Reservation Locks (SET NX EX)"]
    end

    Book --> TypedAPI
    Owner --> TypedAPI
    Sim --> TypedAPI
    TypedAPI -->|HTTP JSON| Routes
    Book -.->|WebSocket| WSHub
    Owner -.->|WebSocket| WSHub
    Sim -.->|WebSocket| WSHub
    Routes --> Services
    Services -->|AsyncMongoClient + Decimal128| Mongo
    Services -->|redis.asyncio| Redis
    Mongo -->|Change Streams: machines, bookings, holding_slots| WSHub
```

---

## โครงสร้างข้อมูล NoSQL (Document & Time-Series Schema)

```mermaid
erDiagram
    USERS ||--o{ BOOKINGS : "creates (customer_user_id)"
    MACHINES ||--o{ BOOKINGS : "reserved_by (machine_id)"
    MACHINES ||--o{ MACHINE_CYCLE_LOGS : "records_cycles (machine_id)"
    MACHINES ||--o{ MAINTENANCE_LOGS : "serviced_by (machine_id)"
    MACHINES ||--o{ MACHINE_TELEMETRY : "emits (meta.machine_id)"
    HOLDING_SLOTS |o--o| BOOKINGS : "holds (current_booking_id)"

    USERS {
        ObjectId _id PK
        string email UK
        string display_name
        string password_hash "PBKDF2-HMAC-SHA256"
        string role "CUSTOMER | OWNER"
        bool email_notifications_enabled
        datetime created_at
        datetime updated_at
    }

    MACHINES {
        ObjectId _id PK
        string code UK
        string label
        string machine_type "WASHER | DRYER"
        int capacity_kg
        string status
        array supported_temps
        object pricing "Decimal128 fields"
        object energy_profile "Decimal128 fields"
        int cycle_count "Lifetime monotonic $inc counter"
        int last_maintained_cycle_count "Baseline for maintenance reset"
        datetime last_maintained_at
        int maintenance_threshold_cycles
        ObjectId current_booking_id
        datetime updated_at
    }

    BOOKINGS {
        ObjectId _id PK
        string booking_code UK
        ObjectId machine_id FK
        string machine_code "Denormalized"
        string customer_alias
        string booking_mode "IMMEDIATE | SCHEDULED"
        string water_temp "COLD | WARM | HOT"
        string status
        object pricing_snapshot "Tier-1 Estimated Decimal128"
        object actual_cost "Tier-2 Actual Telemetry + Water"
        string holding_slot_code
        datetime wash_start_at "Scheduled / actual wash start"
        datetime wash_end_at "Scheduled / expected wash end"
        datetime pickup_scheduled_at "Separate customer pickup time"
        bool auto_hold_after_wash "Graceful Turnover flag (>15m)"
        datetime hold_expires_at
        datetime started_at
        datetime wash_completed_at
        datetime holding_moved_at
        datetime picked_up_at
        datetime created_at
        datetime updated_at
    }

    HOLDING_SLOTS {
        ObjectId _id PK
        string slot_code UK
        string slot_type "BASKET | LOCKER"
        string zone
        string status "EMPTY | OCCUPIED | MAINTENANCE"
        ObjectId current_booking_id FK
        string customer_alias
        string pin_hash "LOCKER only (DB-only)"
        datetime pin_expires_at "LOCKER only"
        datetime occupied_since
        datetime updated_at
    }

    STORE_SETTINGS {
        string _id PK "default"
        string electricity_rate_mode "FLAT | TOU"
        Decimal128 flat_rate_per_kwh_thb
        Decimal128 tou_on_peak_rate_per_kwh_thb
        Decimal128 tou_off_peak_rate_per_kwh_thb
        Decimal128 water_rate_per_m3_thb
        int holding_grace_period_minutes
        datetime updated_at
    }

    MACHINE_CYCLE_LOGS {
        ObjectId _id PK
        ObjectId machine_id FK
        string machine_code
        string machine_type "WASHER | DRYER"
        int cycle_number "Monotonic per-machine counter"
        string source "BOOKING | SIMULATOR | SYNTHETIC_HISTORY"
        string timing_mode "DEMO | REALTIME"
        string water_temp "COLD | WARM | HOT"
        string weather_condition "SUNNY | CLOUDY | RAINY"
        bool is_weekend
        datetime started_at
        datetime completed_at
        int planned_duration_minutes
        int actual_duration_seconds
        Decimal128 energy_kwh
        Decimal128 total_utility_cost_thb
        Decimal128 revenue_thb
        Decimal128 gross_margin_thb
    }

    MAINTENANCE_LOGS {
        ObjectId _id PK
        ObjectId machine_id FK
        string machine_code
        string machine_type "WASHER | DRYER"
        string maintenance_type "DRUM_CLEAN | BELT_CHECK | FILTER_CLEAN | REPAIR | INSPECTION"
        string performed_by
        string notes
        Decimal128 cost_thb
        int cycles_at_maintenance
        int cycles_since_previous
        bool counter_reset
        int next_threshold_cycles
        datetime performed_at
    }

    AUDIT_LOGS {
        ObjectId _id PK
        string action "LOCKER_MANUAL_OVERRIDE | TARIFF_SETTINGS_UPDATED | MAINTENANCE_RECORDED | MACHINE_UPDATED | BOOKING_OWNER_CANCELLED | SYSTEM_RECOVERY"
        string severity "INFO | MEDIUM | HIGH"
        string actor
        string target_type
        string target_id
        string summary
        object changes "Before/After field diff"
        datetime created_at
    }

    MACHINE_TELEMETRY {
        datetime timestamp "timeField (30d TTL)"
        object meta "metaField: machine_id, machine_code, machine_type"
        Decimal128 power_watts
        Decimal128 water_temp_c
        int drum_rpm
        int remaining_seconds
        int duration_seconds
        Decimal128 energy_kwh_delta
        Decimal128 estimated_cost_delta_thb
        string event_type
    }
```

---

## พอร์ตและการแยกสภาพแวดล้อม Docker (Ports & Docker Isolation)

ชื่อโปรเจกต์ Docker Compose: `laundromat-booking-analytics` (แยกเครือข่าย `laundromat_net` และ Named Volumes เฉพาะโปรเจกต์ ไม่ชนกับโปรเจกต์อื่นในเครื่อง)

| บริการ (Service)        | ชื่อ Container     | พอร์ตเครื่อง Host | พอร์ตใน Container | รายละเอียด                                                        |
| :---------------------- | :----------------- | :---------------: | :---------------: | :---------------------------------------------------------------- |
| **Frontend (`web`)**    | `laundromat-web`   |      `3001`       |      `3000`       | Next.js แบบ standalone รันด้วย non-root user                      |
| **Backend (`api`)**     | `laundromat-api`   |      `8001`       |      `8000`       | FastAPI + Uvicorn รันด้วย non-root user (Swagger ที่ `/docs`)     |
| **MongoDB 8 (`mongo`)** | `laundromat-mongo` |      `27018`      |      `27017`      | Single-node Replica Set `rs0` (ตั้งค่าอัตโนมัติผ่าน `mongo-init`) |
| **Redis 7 (`redis`)**   | `laundromat-redis` |      `6380`       |      `6379`       | เปิด AOF persistence สำหรับ TTL hold lock (`hold:machine:*`)      |

### ที่อยู่การเชื่อมต่อ MongoDB (Connection URIs)

- **ภายในเครือข่าย Docker (container `api`):** `mongodb://mongo:27017/laundromat_db?replicaSet=rs0`
- **จากเครื่อง Host (รัน dev / Pytest / MongoDB Compass):** `mongodb://127.0.0.1:27018/laundromat_db?directConnection=true`

---

## เริ่มต้นรันระบบอย่างรวดเร็ว (Quick Start ด้วย Docker Compose)

1. คัดลอกไฟล์ตัวอย่างตัวแปรสภาพแวดล้อม (ไม่บังคับ — ค่าเริ่มต้นสามารถรันได้ทันที):
   ```bash
   cp .env.example .env
   ```
2. Build และสตาร์ททุกบริการ:

   ```bash
   docker compose up --build
   ```

   > หมายเหตุ: ระบบจะตั้งค่า Replica Set `rs0`, สร้าง Time-Series collection (`machine_telemetry`), เปิด `$jsonSchema` validators ทั้ง 8 คอลเลกชัน (`machines`, `bookings`, `holding_slots`, `store_settings`, `machine_cycle_logs`, `users`, `maintenance_logs`, `audit_logs`) + Indexes และเติมข้อมูลเริ่มต้น (`store_settings` โหมด `FLAT`, เครื่องซัก 4 ตู้ `W-10A`/`W-10B`/`W-14A`/`W-18A` + เครื่องอบ 2 ตู้ `D-14A`/`D-18A`, ช่องตะกร้า `H-01`–`H-03` โหมด `BASKET`, ตู้ล็อกเกอร์ `L-01`–`L-02` โหมด `LOCKER` และตั๋วจองตัวอย่าง 1 รายการ) ให้อัตโนมัติ นอกจากนี้สามารถเลือกสร้างข้อมูลพยากรณ์ย้อนหลัง **30 / 60 / 90 วัน** บนหน้า `/owner` (`POST /api/analytics/seed-history`) เพื่อดูกราฟ บันทึกรอบใช้งานเครื่อง และพยากรณ์ได้ทันที

3. เปิดใช้งานผ่านเบราว์เซอร์:
   - **หน้าแรก (สลับบทบาท & เช็กสถานะระบบ):** http://localhost:3001
   - **หน้าจองคิวลูกค้า (Mobile-First):** http://localhost:3001/book
   - **แดชบอร์ดเจ้าของร้าน (Owner Analytics):** http://localhost:3001/owner
   - **ตัวจำลองเครื่องซัก IoT (Simulator):** http://localhost:3001/simulator
   - **เอกสาร API (Swagger UI):** http://localhost:8001/docs
   - **ตรวจสอบสถานะระบบ (Health Check):** http://localhost:8001/api/health

---

## การพัฒนาและทดสอบบนเครื่อง (Local Development & Verification)

### ฝั่ง Backend (`api/`)

```bash
cd api
python -m venv .venv
# Windows PowerShell:
.\.venv\Scripts\Activate.ps1
# macOS / Linux:
# source .venv/bin/activate

pip install -r requirements.txt
python -m ruff check app tests
python -m pytest -v

# ตัวอย่างการรัน API บนเครื่องโดยต่อไปยัง MongoDB/Redis ใน Docker:
# MONGO_URI=mongodb://127.0.0.1:27018/laundromat_db?directConnection=true REDIS_URL=redis://127.0.0.1:6380/0 uvicorn app.main:app --reload --port 8001
```

### ฝั่ง Frontend (`web/`)

```bash
cd web
npm install
npm run lint
npm run typecheck
npm run build
npm run dev
```

---

## มาตรฐานสถาปัตยกรรมที่วางไว้ในระบบ (Architectural Guardrails)

- **PyMongo Native Async:** ใช้ `from pymongo import AsyncMongoClient` (`pymongo>=4.13`) โดยตรง ไม่ใช้ไลบรารี `motor` ที่เลิกสนับสนุนแล้ว
- **ความแม่นยำทางการเงินและพลังงาน:** ค่าบริการ ส่วนต่างอุณหภูมิน้ำ และต้นทุนไฟ/น้ำทั้งหมดใช้ `decimal.Decimal` (Python) คู่กับ `bson.decimal128.Decimal128` (MongoDB) และปฏิเสธ binary `float` ตั้งแต่ชั้น Schema Validation (ส่งออกผ่าน JSON เป็น fixed-precision string เช่น `"45.00"`)
- **Strict TypeScript (0 `any`):** เปิด `strict: true` ใน `tsconfig.json` และบังคับกฎ `@typescript-eslint/no-explicit-any: "error"` ทั่วทั้ง `web/src`
- **ไม่มีข้อมูลจำลอง Hardcode ฝั่งหน้าเว็บ:** ทุกหน้าจอเรียกข้อมูลจริงจาก FastAPI ผ่าน Typed API Client (`web/src/lib/api.ts`) โดยแยก `NEXT_PUBLIC_API_URL` (ฝั่งเบราว์เซอร์) และ `INTERNAL_API_URL` (ฝั่ง SSR ในเครือข่าย Docker)
- **Lightweight UI & SVG Motion (Low GPU/CPU Footprint):** ธีม Dark Minimal + Subtle Glassmorphism พร้อมผังแยกโซนตู้หน้าร้าน (`ShopFloorBay` แยกโซนเครื่องซัก 4 ตู้ / เครื่องอบ 2 ตู้) และแอนิเมชันถังซัก/อบ (`WashingMachineVisual`) พัฒนาด้วย **Tailwind CSS, CSS `@keyframes` และ Inline SVG เท่านั้น** (ไม่ใช้ WebGL/Three.js, ไม่ใช้ `background-attachment: fixed` หรือ per-card `backdrop-filter` ที่กิน GPU และรองรับ `prefers-reduced-motion: reduce`) พร้อมโครงสร้างโค้ดแบบ Modular Sub-components แยกชัดเจน (`web/src/components/book/*`, `web/src/components/owner/*` และ `web/src/components/simulator/*`)
- **Security Hardening & Owner Passcode Guard:**
  - **Owner Passcode Guard:** Endpoint ฝั่งเจ้าของร้าน (`POST/PATCH /api/machines`, `PATCH /api/settings`, `POST /api/holding-slots`, `manual_override`, `POST /api/bookings/{id}/owner-cancel`, `POST /api/analytics/seed-history`) ผูก Dependency [owner_auth.py](api/app/utils/owner_auth.py) ที่ตรวจ header `X-Owner-Passcode` ด้วย `hmac.compare_digest` — ค่าเริ่มต้นเป็น **Demo Mode (`ENFORCE_OWNER_AUTH=false`)** และเปิด Strict Mode ได้ด้วย `ENFORCE_OWNER_AUTH=true`
  - **Booking Ownership (IDOR) Guard & Redis Brute-Force Rate Limiting:** `PATCH /api/bookings/{id}` บังคับยืนยันตัวตนว่าเป็นเจ้าของคิวหรือเจ้าของร้าน (คืน `401`/`403` หากข้ามสิทธิ์), จำกัดจำนวนครั้งเดารหัสผิดด้วย **Redis Counter + TTL** (เกิน 5 ครั้งใน 5 นาทีคืน **`429 Too Many Requests`** + `Retry-After`) ทั้งฝั่ง Customer Login (`ratelimit:auth_login:*`) และตู้ `LOCKER` 4-digit PIN (`ratelimit:locker_pin:*`), พร้อม HTML-escape ค่าจากผู้ใช้ทุกจุดก่อนส่งอีเมล SMTP
- **Resilience & Lifecycle Automation (`lifecycle_service.py`):** มี **Background Hold Sweeper** กวาดคิว `RESERVED` ที่หมดอายุอัตโนมัติทุก 15 วินาทีเพื่อให้สถานะคืน `AVAILABLE` สดผ่าน Change Streams โดยไม่ต้องรีเฟรชหน้าเว็บ และมี **Startup Crash Recovery** กู้คืนเครื่องที่ค้าง `RUNNING` หลังเซิร์ฟเวอร์รีสตาร์ทพร้อมบันทึก `SYSTEM_RECOVERY` ลง `audit_logs`
- **ความปลอดภัยระดับ Container:** ทั้ง `api/Dockerfile` และ `web/Dockerfile` รันโปรเซสด้วย non-root user

---

## ข้อควรพิจารณาด้าน NoSQL & Trade-offs (Design Decisions)

- **การกันจองซ้อน (Double-Booking Prevention) และจองเวลาล่วงหน้าแยกเวลารับผ้า — ทำไม Compound Index อย่างเดียวไม่พอ:**
  - Compound Index แบบ Partial (`idx_bookings_machine_schedule` บน `(machine_id, wash_start_at, wash_end_at)` ด้วย `partialFilterExpression: { status: { $in: [...] } }`) ช่วยเร่งความเร็วในการค้นหา (`IXSCAN`) แต่ **ไม่สามารถบังคับความเป็นเอกลักษณ์แบบช่วงเวลาทับซ้อน (Time-Range Uniqueness)** ได้ด้วยตัวมันเอง
  - **Trade-off ที่เลือกใช้:**
    - โหมด **`IMMEDIATE`** (จองใช้ทันที): ใช้ **Redis `SET hold:machine:{id} NX EX 300`** เป็นด่านหน้ากัน Race Condition ควบคู่กับ **Atomic `find_one_and_update`** บน `machines` + ตรวจสอบไม่ให้ชนคิว `SCHEDULED` ที่กำลังจะเริ่ม
    - โหมด **`SCHEDULED`** (จองล่วงหน้า + แยกเวลารับผ้า `pickup_scheduled_at` สูงสุด +24 ชม.): ใช้ **Redis per-machine schedule mutex (`SET lock:schedule:{id} NX EX 10`)** คู่กับ **MongoDB Multi-Document Transaction** ตรวจ overlap `[wash_start_at, wash_end_at]` พร้อมเว้น turnover buffer 5 นาที (ดูตารางคิวของแต่ละตู้ผ่าน `GET /api/machines/{id}/schedule`) โดยไม่ล็อกตัวเครื่องล่วงหน้าจนกว่าลูกค้าจะมากด `CHECKED_IN` และหากนัดรับผ้าช้ากว่าเวลาซักเสร็จเกิน Grace Period (15 นาที) ระบบจะติดธง `auto_hold_after_wash: true` แจ้งพนักงานบน `/owner` ให้ย้ายเข้า `BASKET`/`LOCKER` โดยไม่มีค่าปรับล่วงเวลา
- **Polymorphic Document ใน `holding_slots` ด้วยแนวคิด Graceful Turnover (`BASKET` และ `LOCKER` — ไม่มีค่าปรับล่วงเวลา):**
  - แทนที่จะคิดค่าปรับล่วงเวลา (Overtime Fee) หลังสถานะ `WASH_COMPLETED` ระบบให้ **Grace Period 15 นาที** (`HOLDING_GRACE_PERIOD_MINUTES`) หากลูกค้ายังไม่มารับผ้า สามารถย้ายผ้าไปเก็บยัง `holding_slots` เพื่อให้เครื่องซัก/อบกลับสู่สถานะ `AVAILABLE` ทันทีโดยไม่เก็บค่าปรับเพิ่ม
  - `BASKET` (ค่าเริ่มต้นสำหรับเดโม): เก็บเฉพาะฟิลด์พื้นฐาน (`slot_code`, `slot_type`, `zone`, `status`, `current_booking_id`, `customer_alias`, `occupied_since`, `updated_at`) โดยไม่สร้างฟิลด์ PIN
  - `LOCKER` (โหมดเสริมรับผ้าด้วยตัวเอง): เก็บฟิลด์เพิ่มเติม `pin_hash` (เก็บเฉพาะใน MongoDB ไม่ส่งออกผ่าน REST API) และ `pin_expires_at` เพื่อรองรับการปลดล็อกด้วย PIN 4 หลัก
  - ฝั่ง `/owner` เน้นวิเคราะห์ตัวชี้วัดเชิงปฏิบัติการ เช่น **จำนวนครั้งที่ต้องย้ายเข้า Holding** และ **เวลารอรับผ้าเฉลี่ย** เพื่อวางแผนเพิ่มจำนวนตะกร้าหรือเครื่องซักในร้านได้จริง
- **Partial Index บน `bookings` ใช้ `$in` เท่านั้น และไม่ตั้ง `unique=True`:**
  - MongoDB `partialFilterExpression` ไม่รองรับ `$ne` หรือ `$nin` ดังนั้น `idx_bookings_active_machine_partial` จึงกำหนดสถานะด้วย `status: { $in: [...] }` และตั้ง `unique=False` เพื่อให้ในเฟส 2 สามารถเก็บคิวล่วงหน้าหลายรายการบน `machine_id` เดียวกันที่ช่วงเวลาไม่ทับซ้อนได้
- **ขอบเขตของ MongoDB Change Streams vs Time-Series Collection & Concurrent Multi-Machine Simulator:**
  - MongoDB ไม่รองรับการเปิด Change Streams โดยตรงบน Time-Series Collection (`machine_telemetry`) ดังนั้น [ws_manager.py](api/app/services/ws_manager.py) จึงออกแบบให้ Change Streams ติดตามเฉพาะคอลเลกชันเอกสารปกติคือ **`machines`**, **`bookings`** และ **`holding_slots`** ส่วนข้อมูลเซนเซอร์ใน `machine_telemetry` จะถูกบันทึกและยิงเข้า WebSocket Hub โดยตรงจาก [simulator_service.py](api/app/services/simulator_service.py)
  - ฝั่งตัวจำลองรองรับการรันหลายเครื่องพร้อมกันแบบ Non-blocking ผ่าน `SimulatorCycleManager` (`asyncio.Task` แยกต่อเครื่อง พร้อม endpoints `POST /api/simulator/cycles/start`, `GET /api/simulator/cycles/active`, `POST /api/simulator/cycles/stop`) โดยมีทั้ง **โหมดเดโม่เร็ว (`DEMO` ~10 วินาที)** และ **โหมดเวลาจริง (`REALTIME` 1–120 นาที)** ที่ซิงก์ `started_at`, `estimated_finish_at` และตัวนับถอยหลังสดตรงกับนาฬิกาเวลาจริง (`Asia/Bangkok`, UTC+7) พร้อม **ช่องหยอดเหรียญจริง (`+฿5/+฿10/+฿20/+฿50/+฿100` / QR PromptPay)** ที่ตรวจยอดครบและคำนวณเงินทอนด้วย `Decimal128` ฝั่ง Backend และปุ่มเปิดประตูเอาผ้าออกรายตู้ (`POST /api/machines/{id}/unload`) ที่ยิงเซนเซอร์ `DOOR_OPENED` และคืนสถานะ `AVAILABLE` ทันที
- **Immutable Cycle Ledger (`machine_cycle_logs`), สถิติรอบใช้งานเครื่อง (`GET /api/analytics/machine-usage`) & Accounting CSV Exports:**
  - ทุกครั้งที่เครื่องทำงานจบรอบ (ทั้งจากคิวจองลูกค้า `BOOKING`, การรันในตัวจำลอง `SIMULATOR` และข้อมูลประวัติ `SYNTHETIC_HISTORY`) ระบบจะเพิ่ม `machines.cycle_count` แบบอะตอมมิก (`$inc`) พร้อมบันทึกประวัติลง `machine_cycle_logs` ครบทุกมิติ (`cycle_number`, `timing_mode`, `water_temp`, `weather_condition`, เวลาเริ่ม–จบจริง และ `Decimal128` รายได้/ต้นทุน) เพื่อให้เจ้าของร้านตรวจสอบได้ว่าเครื่องแต่ละตู้ใช้งานไปแล้วกี่รอบและนำไปคำนวณพยากรณ์ต่อได้ตรง ๆ
  - เจ้าของร้านสามารถดาวน์โหลดรายงานบัญชี CSV แบบ **UTF-8 BOM** (เปิดใน Microsoft Excel ภาษาไทยไม่เพี้ยน, รวมยอดด้วย `Decimal` และป้องกัน CSV Formula Injection) ได้ 3 รูปแบบจาก `/owner`: `GET /api/analytics/export/cycle-logs.csv`, `GET /api/analytics/export/monthly-summary.csv` (รวมกำไรสุทธิหลังหักต้นทุนน้ำ-ไฟและค่าซ่อมบำรุงรายเดือน) และ `GET /api/analytics/export/maintenance-logs.csv`
- **2-Tier Utility Cost (`store_settings` รองรับ `FLAT` & `TOU`) และ Gross Margin:**
  - เก็บอัตราค่าไฟ/ค่าน้ำใน `store_settings` (`_id: "default"`) รองรับทั้ง **FLAT** และ **TOU** (On-Peak จ.–ศ. 09:00–21:59 / Off-Peak กลางคืนและ ส.–อา. ตามเวลาไทย UTC+7) พร้อมค่าน้ำประปาต่อ ลบ.ม. (`1 m³ = 1,000 L`)
  - **Tier 1 (`pricing_snapshot` ตอนจอง):** ประเมินค่าไฟตามอุณหภูมิน้ำ (`COLD`/`WARM`/`HOT`) + ค่าน้ำจากความจุเครื่อง
  - **Tier 2 (`actual_cost` ตอนจบ `WASH_COMPLETED`):** รวมพลังงานจริงจาก `machine_telemetry` ($\Delta E_{\text{kWh}} = \frac{W}{1000} \times \frac{\Delta t}{3600}$) บวกค่าน้ำประเมิน เพื่อคำนวณ **Gross Margin ต่อรอบ** (หากไม่มี telemetry ยิงเข้ามาในรอบนั้น จะ fallback เป็นค่าประเมินโดยอัตโนมัติ)
- **Baseline Statistical Forecast (`GET /api/analytics/forecast`) & `$facet` Summary (`GET /api/analytics/summary`):**
  - ใช้ MongoDB **`$facet`** ใน `/api/analytics/summary` สรุป KPI รายได้ ต้นทุนน้ำ-ไฟจริง และ Graceful Turnover ภายในคิวรีเดียว
  - ใช้ MongoDB Aggregation (`$dateToString`, `$dayOfWeek`, `$hour`, `$group`) บน `machine_cycle_logs` (ย้อนหลังสูงสุด 90 วัน) ร่วมกับ **NumPy** ใน `/api/analytics/forecast` คำนวณ **Weighted Moving Average + Day-of-Week Seasonality ± 1 SD** 7 วันข้างหน้า, ช่วงเวลาพีค `(day_of_week, hour)`, **ผลกระทบสภาพอากาศ (`SUNNY`/`CLOUDY`/`RAINY`) ต่อยอดเครื่องอบผ้า** และคาดการณ์จำนวนวันที่เหลือก่อนถึงรอบบำรุงรักษาจาก `cycle_count`
- **Database-Level `$jsonSchema` Validation, Atomic `cycle_count`, Maintenance Reset (`maintenance_logs`) & Audit Trail (`audit_logs`):**
  - คอลเลกชันเอกสารหลักครบทั้ง 8 ตัว (`machines`, `bookings`, `holding_slots`, `store_settings`, `machine_cycle_logs`, `users`, `maintenance_logs`, `audit_logs`) ถูกกำหนด `$jsonSchema` validator ระดับ MongoDB ใน [db.py](api/app/db.py) (`validationLevel: "moderate"`, `validationAction: "error"`) ควบคู่กับ Pydantic v2
  - เมื่อเจ้าของร้านบันทึกการล้างถังหรือซ่อมบำรุง (`POST /api/machines/{id}/maintenance`, ดูประวัติผ่าน `GET /api/machines/maintenance-logs`) ระบบจะรัน **MongoDB Multi-Document Transaction** เพื่อบันทึกเอกสารลง `maintenance_logs` (ค่าใช้จ่ายเป็น `Decimal128`) และอัปเดต `last_maintained_cycle_count = cycle_count` ทำให้ตัวนับรอบดูแลรักษา (`cycles_since_maintenance`) และตัวพยากรณ์วันครบซ่อมรีเซ็ตกลับเป็น 0 โดยไม่สูญเสียยอดสะสมตลอดอายุการใช้งาน (`cycle_count`)
  - การกระทำสำคัญฝั่งเจ้าของร้าน (`LOCKER_MANUAL_OVERRIDE` ระดับ `HIGH`, `TARIFF_SETTINGS_UPDATED` ระดับ `MEDIUM`, `MAINTENANCE_RECORDED` ระดับ `INFO`, `MACHINE_UPDATED` ระดับ `MEDIUM`) จะถูกบันทึกลงคอลเลกชัน `audit_logs` พร้อม Before/After diff และเรียกดูย้อนหลังได้ผ่าน `GET /api/analytics/audit-logs` บนหน้า `/owner`
- **Customer Auth, SMTP Email Notifications & Live OpenWeatherMap + Redis Cache:**
  - ลูกค้าต้องสมัคร/เข้าสู่ระบบบน `/book` (`POST /api/auth/register`, `POST /api/auth/login` เก็บ PBKDF2 password hash ใน `users` + เพิกถอน token ผ่าน Redis `auth:revoked:{jti}`) ก่อนจองคิว (`POST /api/bookings` บังคับ Bearer token) เพื่อให้ระบบส่งอีเมลแจ้งเตือนอัตโนมัติในนาม **SpinFlow Smart Laundromat** ทุกสถานะสำคัญ (`RESERVED`, `RUNNING`, `WASH_COMPLETED`, `MOVED_TO_HOLDING` พร้อมรหัส PIN ล็อกเกอร์ 4 หลัก, และ `COMPLETED`)
  - ดึงสภาพอากาศจริงจาก **OpenWeatherMap API** (`GET /api/weather/current`) พร้อมแคชลง **Redis TTL 15 นาที** (`weather:current:{lat}:{lon}`) เพื่อนำแท็กอากาศจริง (`SUNNY`/`CLOUDY`/`RAINY`) ไปบันทึกลง `machine_cycle_logs` สำหรับการพยากรณ์โดยอัตโนมัติ (กำหนดค่าผ่าน `.env` ที่ gitignore ไว้ทั้งหมด)
- **Idempotent Replica Set Bootstrap:**
  - `mongo-init` ตรวจ `rs.status()` ก่อนเรียก `rs.initiate(...)` เพื่อไม่ให้พังเมื่อรีสตาร์ท และฝั่ง `api` ([db.py](api/app/db.py)) มีกลไก retry รอจน `hello().isWritablePrimary` เป็น `true` ก่อนสร้าง Time-Series collection และ Indexes

---

## ข้อจำกัดและสมมติฐานของระบบ (Limitations & Assumptions)

โปรเจกต์นี้ออกแบบเพื่อสาธิตสถาปัตยกรรมซอฟต์แวร์และฐานข้อมูล **NoSQL (MongoDB + Redis)** แบบครบวงจร โดยแยกข้อจำกัดจากโลกจริงหน้าร้านไว้อย่างชัดเจนดังนี้:

1. **การจำลองฮาร์ดแวร์ (Virtual IoT Simulator แทนอุปกรณ์จริง):**
   - ข้อมูลกำลังไฟ อุณหภูมิน้ำ รอบปั่น และสถานะรอบซักถูกสร้างจาก `/simulator` แทนบอร์ดควบคุมเครื่องซักผ้า/ตู้ล็อกเกอร์จริง (ESP32/PLC) แต่จัดเก็บและประมวลผลใน MongoDB Time-Series (`machine_telemetry`) จริง
2. **พฤติกรรมผู้ใช้งานหน้าร้าน (Human & Operational Friction):**
   - ในการใช้งานจริง ลูกค้าอาจไม่กด Check-in/ปิดงานตามลำดับ หรือเป็นลูกค้า Walk-in ที่ไม่สะดวกเปิดเว็บ รวมถึงกรณีข้อพิพาทเรื่องการย้ายผ้าออกจากเครื่อง (`BASKET`/`LOCKER`) ซึ่งซอฟต์แวร์ช่วยบันทึกประวัติ (Audit Trail) ได้ แต่ไม่สามารถทดแทนกติกาหน้าร้านหรือการตรวจสอบโดยพนักงานได้ทั้งหมด
3. **กฎหมาย ความเป็นส่วนตัว และระบบชำระเงินจริง (Legal, PDPA & Payment):**
   - โปรเจกต์นี้ **ไม่เชื่อมต่อ Payment Gateway จริง** และ **ตัดฟีเจอร์ Overtime Fee ออกโดยตั้งใจ** เพื่อลดความซับซ้อนด้านการหักเงินอัตโนมัติ การคืนเงิน (Refund) ใบเสร็จ และความขัดแย้งกับลูกค้า
   - ในโหมดเดโมเก็บเพียงชื่อเล่น/ข้อมูลอ้างอิง (`customer_alias`) หากนำไปใช้งานจริงกับเบอร์โทร บัญชี LINE หรือรูปถ่ายหลักฐาน ต้องเพิ่มขั้นตอนขอความยินยอม (Consent) และนโยบายเก็บ/ลบข้อมูลตาม **PDPA**
4. **การกู้คืนกรณีฉุกเฉิน (Maintenance & Manual Override):**
   - ในสภาพแวดล้อมจริงอาจเกิดไฟดับ อินเทอร์เน็ตหลุด หรือฐานข้อมูลหยุดชะงักชั่วคราว จึงจำเป็นต้องมีสิทธิ์ **Manual Override** สำหรับเจ้าของร้านในการปลดล็อกสถานะเครื่อง (`RUNNING`/`RESERVED`) หรือช่องพักผ้าด้วยมือเมื่อเกิดเหตุขัดข้อง
5. **ความคุ้มค่าทางธุรกิจและขอบเขตต้นทุน/การพยากรณ์ (Cost, Margin & Forecast Scope):**
   - การออกแบบเน้นสมดุลระหว่างความถูกต้องของข้อมูลกับความง่ายในการใช้งาน (เช่น เลือกใช้ **Graceful Turnover** แทนการปรับเงินรายนาที และคงขั้นตอนจองให้น้อยที่สุดเพื่อไม่ให้ลูกค้าหนีไปใช้ร้านคู่แข่ง)
   - ตัวเลข **Gross Margin** คำนวณจาก `รายได้ − ค่าไฟ (Telemetry/ประเมิน) − ค่าน้ำประเมิน` เท่านั้น **ยังไม่รวมต้นทุนคงที่รายเดือน** เช่น ค่าเช่าพื้นที่ ค่าอินเทอร์เน็ต ค่าเสื่อมราคาเครื่อง และค่าแก๊สกรณีเครื่องอบใช้ระบบแก๊ส
   - ฟีเจอร์พยากรณ์บน `/owner` เป็น **Baseline Statistical Forecast (Weighted Moving Average + Day-of-Week Seasonality ± 1 SD)** ไม่ใช่โมเดล AI ขั้นสูง ในระยะเดโม่รองรับการสร้างชุดข้อมูลจำลองย้อนหลังได้ **30 / 60 / 90 วัน** พร้อมจำลองรูปแบบสภาพอากาศ (`SUNNY` / `CLOUDY` / `RAINY`) และบันทึกใน `machine_cycle_logs` เพื่อสาธิตการทำงานเต็มรูปแบบ แต่การตัดสินใจลงทุนในร้านจริงควรแทนที่ด้วยข้อมูลการใช้งานจริงต่อเนื่องอย่างน้อย 2–3 เดือนขึ้นไป
