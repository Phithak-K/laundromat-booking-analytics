# laundromat-booking-analytics (SpinFlow)

ระบบเว็บจัดการร้านสะดวกซักอัจฉริยะ (Smart Laundromat) ที่รวม **การจองคิวออนไลน์**, **ตะกร้าพักผ้าเสมือน (Virtual Holding Locker)**, **ตัวจำลองเครื่องซัก IoT (Telemetry Simulator)** และ **ระบบวิเคราะห์ข้อมูลด้วย NoSQL** — พัฒนาบนโครงสร้างตั้งต้น (**Initial Scaffold**) ด้วย **MongoDB 8 (Single-Node Replica Set + Time-Series)**, **Redis 7**, **FastAPI + PyMongo Native Async (`AsyncMongoClient`)** และ **Next.js (App Router + Strict TypeScript + Tailwind CSS)**

> **ขอบเขตของโครงสร้างตั้งต้น (Initial Scaffold):** รอบนี้วางสถาปัตยกรรมครบตั้งแต่ต้นจนจบที่รันใช้งานได้จริงด้วย Docker Compose โดยเน้น Strict Typing, ความแม่นยำด้านการเงินด้วย `Decimal128`, การแยกพอร์ตและ Volume อย่างอิสระ, การเชื่อมต่อ Frontend–Backend ผ่าน Typed API Client (ไม่มีข้อมูลจำลอง hardcode ฝั่งหน้าเว็บ) และวางจุด `TODO` ชัดเจนสำหรับต่อยอดลอจิกธุรกิจและ MongoDB Aggregation Pipelines ขั้นสูง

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
        Services["Domain Services (Pricing, Booking, Holding, Analytics)"]
        WSHub["WebSocket Hub (/ws/live)"]
    end

    subgraph NoSQL["ชั้นฐานข้อมูล NoSQL"]
        Mongo["MongoDB 8 Replica Set rs0 (:27018 -> 27017)\nDocuments + Time-Series + Change Streams"]
        Redis["Redis 7 (:6380 -> 6379)\nTTL Reservation Locks & Countdowns"]
    end

    Book --> TypedAPI
    Owner --> TypedAPI
    Sim --> TypedAPI
    TypedAPI -->|HTTP JSON| Routes
    Book -.->|WebSocket| WSHub
    Owner -.->|WebSocket| WSHub
    Routes --> Services
    Services -->|AsyncMongoClient + Decimal128| Mongo
    Services -->|redis.asyncio| Redis
    Mongo -.->|Change Streams TODO| WSHub
```

---

## โครงสร้างข้อมูล NoSQL (Document & Time-Series Schema)

```mermaid
erDiagram
    MACHINES ||--o{ BOOKINGS : "reserved_by (machine_id)"
    MACHINES ||--o{ MACHINE_TELEMETRY : "emits (meta.machine_id)"
    HOLDING_SLOTS |o--o| BOOKINGS : "holds (current_booking_id)"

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
        int cycle_count "Atomic $inc counter"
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
        string water_temp "COLD | WARM | HOT"
        string status
        object pricing_snapshot "Tier-1 Estimated Decimal128"
        object actual_cost "Tier-2 Actual Telemetry + Water"
        string holding_slot_code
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
| **Redis 7 (`redis`)**   | `laundromat-redis` |      `6380`       |      `6379`       | เปิด AOF persistence สำหรับ TTL hold lock และตัวนับถอยหลัง        |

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

   > หมายเหตุ: ระบบจะตั้งค่า Replica Set `rs0`, สร้าง Time-Series collection (`machine_telemetry`) + Indexes และเติมข้อมูลเริ่มต้น (เครื่องซัก/อบ 4 เครื่อง, ช่องตะกร้า `H-01`–`H-03` โหมด `BASKET`, ตู้ล็อกเกอร์ `L-01`–`L-02` โหมด `LOCKER` และตั๋วจองตัวอย่าง 1 รายการ) ให้อัตโนมัติ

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
- **ความปลอดภัยระดับ Container:** ทั้ง `api/Dockerfile` และ `web/Dockerfile` รันโปรเซสด้วย non-root user

---

## ข้อควรพิจารณาด้าน NoSQL & Trade-offs (Design Decisions)

- **การกันจองซ้อน (Double-Booking Prevention) — ทำไม Compound Index อย่างเดียวไม่พอ:**
  - Compound Index (เช่น `(machine_id, status)` หรือในเฟสขยายแบบช่วงเวลา `(machine_id, wash_start_at, wash_end_at)`) ช่วยเร่งความเร็วในการค้นหา (`IXSCAN`) แต่ **ไม่สามารถบังคับความเป็นเอกลักษณ์แบบช่วงเวลาทับซ้อน (Time-Range Uniqueness)** ได้ด้วยตัวมันเอง
  - **Trade-off ที่เลือกใช้:** ใช้ **Redis `SET NX EX` TTL Lock** เป็นด่านหน้าเพื่อกัน Race Condition แบบความหน่วงต่ำ (และหมดอายุอัตโนมัติใน 5 นาทีหากลูกค้าไม่มาเช็กอิน) ควบคู่กับ **Atomic `find_one_and_update` / MongoDB Multi-Document Transaction** บน Replica Set `rs0` เป็นด่านยืนยันความถูกต้องระดับฐานข้อมูล
- **Polymorphic Document ใน `holding_slots` ด้วยแนวคิด Graceful Turnover (`BASKET` และ `LOCKER` — ไม่มีค่าปรับล่วงเวลา):**
  - แทนที่จะคิดค่าปรับล่วงเวลา (Overtime Fee) หลังสถานะ `WASH_COMPLETED` ระบบให้ **Grace Period 15 นาที** (`HOLDING_GRACE_PERIOD_MINUTES`) หากลูกค้ายังไม่มารับผ้า สามารถย้ายผ้าไปเก็บยัง `holding_slots` เพื่อให้เครื่องซัก/อบกลับสู่สถานะ `AVAILABLE` ทันทีโดยไม่เก็บค่าปรับเพิ่ม
  - `BASKET` (ค่าเริ่มต้นสำหรับเดโม): เก็บเฉพาะฟิลด์พื้นฐาน (`slot_code`, `slot_type`, `zone`, `status`, `current_booking_id`, `customer_alias`, `occupied_since`, `updated_at`) โดยไม่สร้างฟิลด์ PIN
  - `LOCKER` (โหมดเสริมรับผ้าด้วยตัวเอง): เก็บฟิลด์เพิ่มเติม `pin_hash` (เก็บเฉพาะใน MongoDB ไม่ส่งออกผ่าน REST API) และ `pin_expires_at` เพื่อรองรับการปลดล็อกด้วย PIN 4 หลัก
  - ฝั่ง `/owner` เน้นวิเคราะห์ตัวชี้วัดเชิงปฏิบัติการ เช่น **จำนวนครั้งที่ต้องย้ายเข้า Holding** และ **เวลารอรับผ้าเฉลี่ย** เพื่อวางแผนเพิ่มจำนวนตะกร้าหรือเครื่องซักในร้านได้จริง
- **Partial Index บน `bookings` ใช้ `$in` เท่านั้น และไม่ตั้ง `unique=True`:**
  - MongoDB `partialFilterExpression` ไม่รองรับ `$ne` หรือ `$nin` ดังนั้น `idx_bookings_active_machine_partial` จึงกำหนดสถานะด้วย `status: { $in: [...] }` และตั้ง `unique=False` เพื่อให้ในเฟส 2 สามารถเก็บคิวล่วงหน้าหลายรายการบน `machine_id` เดียวกันที่ช่วงเวลาไม่ทับซ้อนได้
- **ขอบเขตของ MongoDB Change Streams vs Time-Series Collection:**
  - MongoDB ไม่รองรับการเปิด Change Streams โดยตรงบน Time-Series Collection (`machine_telemetry`) ดังนั้น [ws_manager.py](api/app/services/ws_manager.py) จึงออกแบบให้ Change Streams ติดตามเฉพาะคอลเลกชันเอกสารปกติคือ **`machines`**, **`bookings`** และ **`holding_slots`** ส่วนข้อมูลเซนเซอร์ใน `machine_telemetry` จะถูกบันทึกและยิงเข้า WebSocket Hub โดยตรงจาก [simulator_service.py](api/app/services/simulator_service.py)
- **2-Tier Utility Cost (`store_settings` รองรับ `FLAT` & `TOU`) และ Gross Margin:**
  - เก็บอัตราค่าไฟ/ค่าน้ำใน `store_settings` (`_id: "default"`) รองรับทั้ง **FLAT** และ **TOU** (On-Peak จ.–ศ. 09:00–21:59 / Off-Peak กลางคืนและ ส.–อา. ตามเวลาไทย UTC+7) พร้อมค่าน้ำประปาต่อ ลบ.ม. (`1 m³ = 1,000 L`)
  - **Tier 1 (`pricing_snapshot` ตอนจอง):** ประเมินค่าไฟตามอุณหภูมิน้ำ (`COLD`/`WARM`/`HOT`) + ค่าน้ำจากความจุเครื่อง
  - **Tier 2 (`actual_cost` ตอนจบ `WASH_COMPLETED`):** รวมพลังงานจริงจาก `machine_telemetry` ($\Delta E_{\text{kWh}} = \frac{W}{1000} \times \frac{\Delta t}{3600}$) บวกค่าน้ำประเมิน เพื่อคำนวณ **Gross Margin ต่อรอบ** (หากไม่มี telemetry ยิงเข้ามาในรอบนั้น จะ fallback เป็นค่าประเมินโดยอัตโนมัติ)
- **Baseline Statistical Forecast (`GET /api/analytics/forecast`):**
  - ใช้ MongoDB Aggregation (`$facet`, `$dateToString`, `$dateToParts`) ร่วมกับ **NumPy** คำนวณ **Weighted Moving Average ± 1 SD** 7 วันข้างหน้า, ช่วงเวลาพีค `(day_of_week, hour)` และคาดการณ์จำนวนวันที่เหลือก่อนถึงรอบบำรุงรักษาจาก `cycle_count`
- **Database-Level `$jsonSchema` Validation & Atomic `cycle_count`:**
  - คอลเลกชันหลัก (`machines`, `bookings`, `holding_slots`) ถูกกำหนด `$jsonSchema` validator ระดับ MongoDB ใน [db.py](api/app/db.py) (`validationLevel: "moderate"`, `validationAction: "error"`) ควบคู่กับ Pydantic v2 และนับจำนวนรอบซักสะสมด้วย `$inc: { cycle_count: 1 }` บน `machines` เมื่อรอบซักจบ (`WASH_COMPLETED`) เพื่อช่วยเจ้าของร้านวางแผนซ่อมบำรุง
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
   - ฟีเจอร์พยากรณ์บน `/owner` เป็น **Baseline Statistical Forecast (Weighted Moving Average / Linear Trend)** ไม่ใช่โมเดล AI ขั้นสูง ในระยะเดโม่ข้อมูลย้อนหลัง 21 วันเป็นข้อมูลจำลอง จึงสะท้อนเฉพาะ pattern ที่ seed ไว้ และยังไม่ครอบคลุมปัจจัยภายนอกอย่างฝนตก วันหยุดยาว หรือช่วงสอบ (ควรเก็บข้อมูลร้านจริงอย่างน้อย 2–3 เดือนขึ้นไปก่อนใช้ตัดสินใจลงทุน)
