# laundromat-booking-analytics (SpinFlow)

Smart Laundromat Queue Booking, Virtual Holding Locker, IoT Telemetry Simulator, and NoSQL Analytics platform — **Initial Scaffold** built with **MongoDB 8 (Single-Node Replica Set + Time-Series)**, **Redis 7**, **FastAPI + PyMongo Native Async (`AsyncMongoClient`)**, and **Next.js (App Router + strict TypeScript + Tailwind CSS)**.

> **Scope Note:** This initial scaffold delivers a clean, runnable end-to-end architecture with strict typing, Decimal128 financial safety, isolated Docker Compose networking, typed Frontend-to-Backend API integration, and explicit `TODO` markers for advanced business rules and MongoDB Aggregation Pipelines.

---

## System Architecture

```mermaid
flowchart LR
    subgraph Client["Clients (Browser / PWA)"]
        Book["/book — Customer Mobile UI"]
        Owner["/owner — Owner Dashboard"]
        Sim["/simulator — Virtual IoT Simulator"]
    end

    subgraph Web["web (Next.js App Router :3001 -> 3000)"]
        TypedAPI["src/lib/api.ts (Typed Fetch Client)"]
    end

    subgraph API["api (FastAPI + PyMongo Async :8001 -> 8000)"]
        Routes["REST Routers (/api/*)"]
        Services["Domain Services (Pricing, Booking, Holding, Analytics)"]
        WSHub["WebSocket Hub (/ws/live)"]
    end

    subgraph NoSQL["NoSQL Data Layer"]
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

## NoSQL Document & Time-Series Schema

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
        object pricing_snapshot "Immutable Decimal128"
        string holding_slot_code
        datetime hold_expires_at
        datetime created_at
        datetime updated_at
    }

    HOLDING_SLOTS {
        ObjectId _id PK
        string slot_code UK
        string zone
        string status "EMPTY | OCCUPIED | MAINTENANCE"
        ObjectId current_booking_id FK
        string customer_alias
        string pin_hint
        datetime occupied_since
        datetime updated_at
    }

    MACHINE_TELEMETRY {
        datetime timestamp "timeField (30d TTL)"
        object meta "metaField: machine_id, machine_code, machine_type"
        Decimal128 power_watts
        Decimal128 water_temp_c
        int drum_rpm
        int remaining_seconds
        Decimal128 estimated_cost_delta_thb
        string event_type
    }
```

---

## Ports & Docker Isolation

Compose project name: `laundromat-booking-analytics` (isolated network `laundromat_net` and dedicated volumes).

| Service | Container Name | Host Port | Container Port | Notes |
| :--- | :--- | :---: | :---: | :--- |
| **Frontend (`web`)** | `laundromat-web` | `3001` | `3000` | Next.js standalone, non-root user |
| **Backend (`api`)** | `laundromat-api` | `8001` | `8000` | FastAPI + Uvicorn, non-root user, Swagger at `/docs` |
| **MongoDB 8 (`mongo`)** | `laundromat-mongo` | `27018` | `27017` | Single-node Replica Set `rs0` (auto-initialized by `mongo-init`) |
| **Redis 7 (`redis`)** | `laundromat-redis` | `6380` | `6379` | Append-only persistence for TTL holds & countdowns |

### Connection URIs
- **Inside Docker network:** `mongodb://mongo:27017/laundromat_db?replicaSet=rs0`
- **From Host machine (local dev / Compass):** `mongodb://127.0.0.1:27018/laundromat_db?directConnection=true`

---

## Quick Start (Docker Compose)

1. Copy the environment example (optional — defaults work out of the box):
   ```bash
   cp .env.example .env
   ```
2. Build and start all services:
   ```bash
   docker compose up --build
   ```
3. Open the endpoints:
   - **Web App (Role Switcher):** http://localhost:3001
   - **Customer Mobile Booking:** http://localhost:3001/book
   - **Owner Analytics Dashboard:** http://localhost:3001/owner
   - **Virtual IoT Simulator:** http://localhost:3001/simulator
   - **API Swagger Docs:** http://localhost:8001/docs
   - **Health Check:** http://localhost:8001/api/health

---

## Local Development & Verification

### Backend (`api/`)
```bash
cd api
python -m venv .venv
# Windows PowerShell:
.\.venv\Scripts\Activate.ps1
# macOS / Linux:
# source .venv/bin/activate

pip install -r requirements.txt
python -m pytest -v

# Run API locally against Docker Mongo/Redis:
# MONGO_URI=mongodb://127.0.0.1:27018/laundromat_db?directConnection=true REDIS_URL=redis://127.0.0.1:6380/0 uvicorn app.main:app --reload --port 8001
```

### Frontend (`web/`)
```bash
cd web
npm install
npm run lint
npm run typecheck
npm run build
npm run dev -- --port 3001
```

---

## Architectural Guardrails Built In
- **Native PyMongo Async:** Uses `from pymongo import AsyncMongoClient` (`pymongo>=4.13`) — zero `motor` usage.
- **Exact Financial Precision:** All THB prices, surcharges, overtime rates, and utility costs use Python `decimal.Decimal` ↔ MongoDB `bson.decimal128.Decimal128` (raw binary floats are rejected by schema validation).
- **Strict TypeScript:** `strict: true` and `0` explicit `any` across `web/src`.
- **Zero Hardcoded Mock Data on Frontend:** Every route queries the FastAPI backend through the typed API client (`web/src/lib/api.ts`).
- **Non-Root Containers:** Both `api/Dockerfile` and `web/Dockerfile` drop privileges to dedicated non-root users.
