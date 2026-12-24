# CivicPulse — Live Evaluation Test Cases Report

**Environment:** FastAPI (`http://127.0.0.1:8000`) • SQLite (`data/civicpulse.db`) • Google Gemini (`gemini-3.5-flash-lite`) • TF-IDF Policy RAG (`municipal_sla_policy.md`, 8 sections)  
**Run Date:** 2026-12-24  
**Overall Result:** **6 / 6 Scenarios Passed** (database cleanly reset to 12 seeded records afterward)

---

## Summary Matrix

| # | Scenario | Endpoint(s) Tested | Key Outcome | Status |
| --- | --- | --- | --- | --- |
| **1** | Normal Use Case — Standard Pothole | `POST /api/complaints` | `SCG-2026-1049` → `Roads & Infrastructure`, `Medium` (`48h` SLA), `HITL: false`, live `gemini` | **PASS** |
| **2** | Alternative Scenario — RAG Q&A, Auto-Fill & Track | `POST /api/assistant/chat`, `GET /api/complaints/{id}` | Live `gemini+rag` with policy citations + 1-click Auto-Fill (`Streetlights`) + live tracking | **PASS** |
| **3** | Duplicate Detection & Upvote Escalation | `GET /api/complaints/duplicates`, `POST /upvote` | Duplicate matched `SCG-2026-1048`; 5th upvote auto-escalated `SCG-2026-1043` → `Critical` (`12h` SLA) | **PASS** |
| **4** | Missing / Incomplete Information | `POST /api/complaints` | Minimal `"Road issue"` → Agent 4 flagged `hitlRequired = true` for clarification | **PASS** |
| **5** | Invalid Input / Unknown ID | `GET /api/complaints/SCG-2026-9999` | Graceful HTTP `404` JSON error without server crash | **PASS** |
| **6** | High-Risk Safety Escalation (HITL) & Approval | `POST /api/complaints`, `PATCH /api/complaints/{id}` | Exposed live wire near school → `Critical` (`12h` SLA) + `HITL: true` → Supervisor approved to `In Progress` | **PASS** |

---

## Test Case 1 — Normal Use Case (Standard Pothole Complaint)

- **Input (`POST /api/complaints`):**
  ```json
  {
    "category": "Road and Potholes",
    "description": "There is a standard pothole on the inner service lane near Park Avenue affecting smooth car movement.",
    "location": "Park Avenue Service Lane",
    "landmark": "Near Community Park Gate",
    "coords": [77.2215, 28.6182]
  }
  ```
- **Actual Result (`HTTP 201`):**
  - Ticket ID: `SCG-2026-1049` | Title: `"Standard pothole on Park Avenue service lane"`
  - Department: `Roads & Infrastructure` | Priority: **`Medium`** | SLA: **`48h`** (`On Track`)
  - Confidence: `95%` | `hitlRequired`: `false` | AI Mode: `gemini`
  - Policy Citation: `municipal_sla_policy.md#2-sla-priority-tiers-response-deadlines`
- **4-Agent Execution Trace:**
  1. `Agent 1: Intake & Multimodal Triage` (`gemini`, `2865ms`) — Classified as `Road and Potholes → Roads & Infrastructure (95% confidence)`.
  2. `Agent 2: Policy RAG & Duplicate Check` (`rag+sqlite`, `2ms`) — Retrieved 3 policy clauses; no duplicate found.
  3. `Agent 3: SLA & Priority Explainability` (`gemini`, `2863ms`) — Assigned `Medium (48h SLA)` grounded in Section 2.
  4. `Agent 4: Grounding & HITL Validation` (`policy-guard`, `0ms`) — Auto-Validated; cleared for standard queue.
- **Verdict:** **PASS**

---

## Test Case 2 — Alternative Scenario (AI Assistant Q&A → Auto-Fill → Tracking)

- **Step 2A — Policy Q&A (`POST /api/assistant/chat`):**
  - Input: `{"message": "What is the SLA policy for critical municipal complaints?"}`
  - Actual Result (`HTTP 200`, `mode: "gemini+rag"`):
    - Citations: `municipal_sla_policy.md#1-purpose-governance-scope`, `municipal_sla_policy.md#2-sla-priority-tiers-response-deadlines`
    - Reply: Confirmed **12-hour SLA** for Critical Tier threats (life, health, schools, hospitals, infrastructure collapse) with mandatory rapid-response dispatch and supervisor notification.
- **Step 2B — Civic Issue Auto-Fill Intent (`POST /api/assistant/chat`):**
  - Input: `{"message": "Broken streetlight at Nehru Park Gate"}`
  - Actual Result (`HTTP 200`, `type: "autofill"`, `mode: "gemini"`):
    - Extracted `category: "Streetlights"`, `department: "Street Lighting & Power"`, `location: "Nehru Park Gate"`, `priority: "Medium"`, `slaHours: 48`.
- **Step 2C — Tracking Lookup (`GET /api/complaints/SCG-2026-1049`):**
  - Actual Result (`HTTP 200`): Returned live `status: "Pending"` and `sla: "On Track" (48h left)`.
- **Verdict:** **PASS**

---

## Test Case 3 — Duplicate Detection & Upvote Escalation

- **Step 3A — Duplicate Search (`GET /api/complaints/duplicates?category=Drainage&location=Connaught%20Place`):**
  - Actual Result (`HTTP 200`): `found: true`, matched open ticket **`SCG-2026-1048`** (*"Sewage overflow near district school gate"*, 9 upvotes, `Critical`, `Breached` by 6h).
- **Step 3B — Citizen Upvote Escalation (`POST /api/complaints/SCG-2026-1043/upvote`):**
  - `SCG-2026-1043` started at `4` upvotes (`High` priority, `24h` SLA).
  - Actual Result (`HTTP 200`):
    - `upvotes`: **`5`**
    - `escalated`: **`true`**
    - `priority`: **`Critical`** (`slaHours: 12`, SLA recalculated to **`At Risk`, 2.0h left**)
    - Timeline updated: `"Auto-escalated to Critical priority (5 upvotes)."`
- **Verdict:** **PASS**

---

## Test Case 4 — Missing / Incomplete Information

- **Input (`POST /api/complaints`):**
  ```json
  {
    "category": "Other",
    "description": "Road issue",
    "location": "Main Road",
    "coords": [77.2167, 28.6229]
  }
  ```
- **Actual Result (`HTTP 201`):**
  - Ticket ID: `SCG-2026-1050` | Re-classified by Gemini from `Other` → **`Road and Potholes`** (`85%` confidence).
  - Agent 4 **HITL Trigger:** `hitlRequired`: **`true`**
  - `hitlReason`: `"Brief or incomplete description requires supervisor clarification before dispatch."`
- **4-Agent Execution Trace Highlights:**
  1. `Agent 1` (`gemini`, `2235ms`) — Corrected category to `Road and Potholes`.
  2. `Agent 2` (`rag+sqlite`, `0ms`) — Retrieved 3 policy clauses; no duplicate found.
  3. `Agent 3` (`gemini`, `3431ms`) — Assigned baseline `Medium (48h SLA)`.
  4. `Agent 4` (`policy-guard`, `0ms`) — **`flagged`** for Human-in-the-Loop review due to incomplete description (`< 25 chars` / `< 5 words`).
- **Verdict:** **PASS**

---

## Test Case 5 — Invalid Input / Unknown Complaint ID

- **Input:** `GET /api/complaints/SCG-2026-9999`
- **Actual Result:** `HTTP 404`
  ```json
  { "detail": "Complaint SCG-2026-9999 not found." }
  ```
- **Outcome:** Handled cleanly without unhandled exception or server crash. Frontend `track.html` renders the dedicated *"No Record Found"* state with quick recovery buttons.
- **Verdict:** **PASS**

---

## Test Case 6 — High-Risk Safety Escalation (HITL) & Supervisor Approval

- **Step 6A — Creation (`POST /api/complaints`):**
  ```json
  {
    "category": "Streetlights",
    "description": "Exposed live electric wire in flooded road near school entrance causing severe danger.",
    "location": "Lodhi Colony School Road",
    "landmark": "Near Primary School Gate",
    "coords": [77.2241, 28.5876]
  }
  ```
- **Actual Result (`HTTP 201`):**
  - Ticket ID: `SCG-2026-1051` | Title: `"Exposed Live Wire Near School Entrance"`
  - Department: `Street Lighting & Power` | Priority: **`Critical`** | SLA: **`12h`**
  - `hitlRequired`: **`true`** | `hitlReason`: `"Critical 12h SLA requires immediate supervisor dispatch confirmation."`
  - Policy Citation: `municipal_sla_policy.md#3-critical-safety-keyword-triggers`
  - `agentTrace` confirmed: `Agent 1` (`gemini`, `1207ms`) → `Agent 2` (`rag+sqlite`, `1ms`) → `Agent 3` (`gemini`, `1127ms`, safety keywords `'flood'`, `'flooded'`, `'school'`) → `Agent 4` (`flagged`, `policy-guard`).
- **Step 6B — Supervisor HITL Approval (`PATCH /api/complaints/SCG-2026-1051`):**
  ```json
  {
    "status": "In Progress",
    "assignedOfficer": "Duty Supervisor (HITL Approved)",
    "resolutionNote": "Emergency electrical isolation crew dispatched.",
    "timelineNote": "Human supervisor approved AI triage & authorized dispatch (HITL)",
    "hitlRequired": false
  }
  ```
- **Actual Result (`HTTP 200`):**
  - `hitlRequired`: **`false`** | `status`: **`In Progress`** | `assignedOfficer`: `"Duty Supervisor (HITL Approved)"`
  - Timeline updated with supervisor approval and emergency dispatch note.
- **Verdict:** **PASS**

---

## Post-Test Cleanup & Frontend Route Check
- All routes verified `HTTP 200 OK`: `/`, `/index.html`, `/complaint.html`, `/track.html`, `/assistant.html`, `/admin.html`, `/assets/hero-city.webp`, `/css/style.css`.
- `POST /api/admin/reset` returned `HTTP 200` — SQLite restored cleanly to **12 seeded complaints**.
