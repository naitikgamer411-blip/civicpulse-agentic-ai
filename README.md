# CivicPulse — AI-Based Municipal Civic Grievance Operations System

**Domain:** Smart Cities / GovTech — **Problem Statement #19**  
**Stack:** Python FastAPI • SQLite • Google Gemini (`google-genai`, `gemini-3.5-flash-lite`) • TF-IDF Policy RAG • HTML5 / CSS3 / Vanilla JS • MapLibre GL JS • Chart.js

![System Architecture](assets/architecture.png)

---

## 1. Executive Summary

**CivicPulse** is an enterprise-grade, multi-agent civic grievance management platform that transforms how citizens report municipal issues and how city operations teams triage, validate, prioritize, and resolve them.

Instead of relying on manual ticket sorting or black-box LLM responses, CivicPulse coordinates **four specialized agents** over a shared state object, grounds every SLA and routing decision in a versioned **Municipal SLA Policy** via RAG, persists all operations in **SQLite**, and enforces **Human-in-the-Loop (HITL)** supervisor approval for high-risk, ambiguous, duplicate, or low-confidence cases.

---

## 2. Problem Statement & Industry Challenge

### Problem Statement
Municipal authorities receive thousands of heterogeneous civic complaints across roads, sanitation, water supply, drainage, waterlogging, and streetlighting. Unstructured descriptions, duplicate reports, missing location details, and manual routing cause delayed field dispatch, SLA breaches, and low citizen trust.

### Industry Challenges Addressed
1. **Unstructured Intake:** Ordinary citizens describe issues in plain text or voice without knowing municipal department codes.
2. **Duplicate Ticket Floods:** Multiple residents report the same pothole or overflowing drain, fragmenting crew resources.
3. **Missed Critical Hazards:** Safety-critical reports (e.g., exposed live wires near schools, sewage overflows, flooding) get buried in FIFO queues.
4. **Opaque Automation:** Unchecked AI classification can hallucinate departments or breach binding service timelines without audit trails.

### Target Users
- **Citizens:** Residents reporting issues via web form, GPS pin, photo evidence, or voice-enabled AI assistant, and tracking progress/rating resolution quality.
- **Municipal Administrators & Duty Supervisors:** Operations staff monitoring SLA compliance, reviewing HITL alerts, dispatching field officers, exporting CSV reports, and auditing agent decisions.

### Objective
Deliver an explainable, resilient, policy-grounded multi-agent operations platform with real-time SLA enforcement, duplicate consolidation via community upvoting, and full human oversight.

---

## 3. Multi-Agent Architecture

When a citizen submits a grievance (`POST /api/complaints`), the FastAPI server invokes the sequential **Shared-State Orchestrator** (`agents/orchestrator.py`), which passes a mutable state dictionary through four specialized agents and records an auditable `agentTrace` log for every step.

| Step | Agent | File | Responsibility |
| --- | --- | --- | --- |
| **1** | **Intake & Multimodal Triage Agent** | `agents/triage_agent.py` | Analyses text descriptions and optional uploaded images (base64 vision via Gemini) to verify category, craft a concise title, assign the municipal department, and estimate classification confidence. |
| **2** | **Policy RAG & Duplicate Agent** | `agents/rag_duplicate_agent.py` | Queries the TF-IDF Policy Retriever (`rag/retriever.py`) for relevant clauses in `municipal_sla_policy.md` and searches open SQLite complaints for overlapping category + location duplicates. |
| **3** | **SLA & Priority Explainability Agent** | `agents/sla_priority_agent.py` | Combines triage output, retrieved policy clauses, and a deterministic safety-keyword floor to assign `Critical` (12h), `High` (24h), `Medium` (48h), or `Low` (72h) SLA deadlines with a policy-cited rationale. |
| **4** | **Validation & HITL Guard Agent** | `agents/validation_agent.py` | Audits Agents 1–3 against policy invariants (department matrix, SLA hours, grounded citations) and flags `hitlRequired = true` for critical hazards, confidence `< 80%`, duplicate conflicts, brief/incomplete descriptions, or waterlogging/drainage reports lacking image evidence. |
| **★** | **Shared-State Orchestrator** | `agents/orchestrator.py` | Coordinates sequential execution across all 4 agents, generates the complete SQLite-ready record with `agentTrace`, and also powers the RAG-grounded AI Civic Assistant (`POST /api/assistant/chat`). |

### Real Tools & Knowledge Layer
- **Google Gemini Wrapper (`agents/llm_client.py`):** Uses the official `google-genai` SDK (`gemini-3.5-flash-lite`) for structured JSON output and multimodal image inspection, with a safe deterministic fallback when no API key is configured or offline.
- **SQLite Operational Store (`tools/db_tools.py` → `data/civicpulse.db`):** Full CRUD persistence, duplicate keyword matching, community upvoting, 1–5 star ratings, officer assignments, resolution notes, and real-time KPI aggregation. Auto-seeded with 12 realistic complaints (including 2 Breached and 2 At-Risk SLA tickets).
- **SLA & Escalation Engine (`tools/sla_tools.py`):** Computes UTC deadlines, classifies SLA status (`Breached`, `At Risk`, `On Track`, `Met`), scans critical/high urgency keywords, and auto-escalates ticket priority one tier when upvotes reach **5+**.
- **TF-IDF Policy RAG Retriever (`rag/retriever.py` + `rag/documents/municipal_sla_policy.md`):** Zero-dependency pure-Python markdown section chunker and TF-IDF cosine similarity retriever returning verifiable citations (e.g., `municipal_sla_policy.md#2-sla-priority-tiers-response-deadlines`).

---

## 4. Validation, Explainability & Human-in-the-Loop (HITL)

- **Deterministic Safety Floor:** Agent 3 can never downgrade a ticket below its critical safety keyword floor (e.g., `live wire`, `school`, `hospital`, `flood`, `sewage`).
- **Policy Grounding Checks:** Agent 4 verifies department routing, exact SLA hours, and valid RAG chunk citations before persisting.
- **Multi-Agent Execution Trace UI:** Inside the Admin Command Centre Review Modal, every complaint displays the 4-step pipeline trace, execution mode (`gemini`, `rag+sqlite`, `policy-guard`, or `fallback`), latency, confidence score, and policy citation.
- **HITL Approval Gate:** Flagged complaints display a **`HITL Pending`** badge in the management table and a prominent **`Human Approval Required (HITL)`** banner inside the Review Modal with a 1-click **`Approve AI Triage & Dispatch`** action that logs supervisor approval in the ticket timeline.

---

## 5. Key Features

### Citizen Experience
- **Citizen Homepage (`index.html`):** Smart-city hero visual (`hero-city.webp`, 98.7 KB), live KPI snapshot, interactive **MapLibre GL JS** map (OpenFreeMap Liberty tiles) with status-coded pins and popups, and 5-step workflow.
- **Complaint Registration (`complaint.html`):** Category routing hints, real-time auto-priority/SLA preview, **GPS Location Picker** (`navigator.geolocation`), **Live Duplicate Detection** with inline **Upvote (+1)** button, drag-and-drop image evidence preview, and 4-agent confirmation modal.
- **Complaint Tracking (`track.html`):** ID lookup with status badges, SLA status, upvotes, assigned officer, latest resolution note, chronological timeline, and interactive **1–5 Star Citizen Satisfaction Rating**.
- **Voice-Enabled AI Civic Assistant (`assistant.html`):** **Web Speech API** microphone input, live `gemini+rag` policy Q&A with citations, Tracking ID lookup, and **1-click `"Auto-Fill Complaint Form →"`** linking directly into `complaint.html`.

### Admin Command Centre (`admin.html`)
- **Login Gate:** `sessionStorage`-backed evaluator gate (`admin@civicpulse.gov` / `admin123` with 1-click **Fill Demo Credentials**).
- **6 Interactive KPI Cards:** Total, Pending Review, In Progress, Resolved, **SLA Compliance %**, and **Avg. Citizen Rating**.
- **Management Table:** Search, category/priority (including `Critical`)/status filters, sortable SLA & Upvotes columns, pagination, **HITL Pending** badges, and **one-click CSV Export**.
- **Departments & Analytics:** Department workload cards and 4 theme-aware **Chart.js** visualizations.
- **Global Theme System:** Light, Dark, and System preference modes persisted in `localStorage` with zero theme-flash on load.

---

## 6. Technology Stack

| Layer | Technologies |
| --- | --- |
| **Frontend** | HTML5, CSS3 (Custom Properties), Vanilla JavaScript, MapLibre GL JS (OpenFreeMap Liberty), Chart.js, Web Speech API |
| **Backend API** | Python 3.10+, FastAPI, Uvicorn, Pydantic |
| **AI & RAG** | Google Gemini API (`google-genai`, `gemini-3.5-flash-lite`), Pure-Python TF-IDF Cosine Similarity RAG |
| **Database** | SQLite 3 (`data/civicpulse.db`) |
| **Media & Viz** | Pillow (WebP hero optimization), Matplotlib (architecture diagram) |

---

## 7. Folder Structure

```text
Smart Civic Grievance System/
├── app.py                        # FastAPI REST API + static frontend server
├── requirements.txt              # Python dependencies
├── .env.example                  # Environment variable template
├── .gitignore                    # Secret & runtime artifact exclusions
├── README.md                     # Capstone documentation
├── assets/
│   └── architecture.png          # System architecture diagram
├── tests/
│   └── test_cases.md             # 6 live Gartner evaluation test scenarios & results
├── frontend/
│   ├── index.html                # Citizen homepage & MapLibre map
│   ├── complaint.html            # Registration form (GPS, duplicates, evidence)
│   ├── track.html                # Status timeline & 5-star citizen rating
│   ├── assistant.html            # Voice-enabled AI assistant with auto-fill
│   ├── admin.html                # Command centre, HITL banner & trace modal
│   ├── css/style.css             # Unified Light/Dark/System design system
│   ├── js/
│   │   ├── main.js               # Theme manager, API client, SLA helpers & cache
│   │   ├── complaints.js         # Map, form, GPS, duplicate upvote & tracking UI
│   │   ├── admin.js              # Auth gate, KPIs, table, trace, charts & CSV export
│   │   └── assistant.js          # Web Speech API voice input & RAG chat UI
│   └── assets/
│       ├── hero-city.webp        # Optimized hero image (98.7 KB)
│       └── hero-city.jpg         # Original source fallback
├── agents/
│   ├── __init__.py
│   ├── llm_client.py             # google-genai wrapper + safe JSON/text fallback
│   ├── triage_agent.py           # Agent 1: Intake & multimodal triage
│   ├── rag_duplicate_agent.py    # Agent 2: Policy RAG + SQLite duplicate search
│   ├── sla_priority_agent.py     # Agent 3: Priority, SLA & explainability
│   ├── validation_agent.py       # Agent 4: Grounding & HITL guardrails
│   └── orchestrator.py           # Shared-state coordinator & assistant pipeline
├── tools/
│   ├── __init__.py
│   ├── db_tools.py               # SQLite CRUD, upvotes, ratings & KPI queries
│   └── sla_tools.py              # SLA deadlines, breach detection & escalation
├── rag/
│   ├── __init__.py
│   ├── documents/
│   │   └── municipal_sla_policy.md
│   └── retriever.py              # TF-IDF cosine similarity policy retriever
└── data/
    └── civicpulse.db             # Auto-created & pre-seeded SQLite database
```

---

## 8. Setup & Run Instructions

### 1. Install Dependencies
```powershell
cd "C:\Users\NAITIK TRIVEDI\Downloads\Smart Civic Grievance System"
python -m pip install -r requirements.txt
```

### 2. Configure Gemini API Key (Optional but Recommended)
```powershell
Copy-Item .env.example .env
notepad .env
```
Add your Google AI Studio API key:
```env
GEMINI_API_KEY=your_actual_key_here
GEMINI_MODEL=gemini-3.5-flash-lite
```
*(If omitted, CivicPulse automatically runs in **Policy-Grounded Fallback mode** with full functionality.)*

### 3. Start the Full-Stack Server
```powershell
python -m uvicorn app:app --host 127.0.0.1 --port 8000
```

### 4. Open in Browser (Chrome or Edge Recommended)
- **Citizen Portal:** http://localhost:8000/index.html
- **Register Complaint:** http://localhost:8000/complaint.html
- **Track Complaint:** http://localhost:8000/track.html
- **AI Civic Assistant:** http://localhost:8000/assistant.html
- **Admin Command Centre:** http://localhost:8000/admin.html (`admin@civicpulse.gov` / `admin123`)
- **Swagger API Docs:** http://localhost:8000/docs
- **Health Check:** http://localhost:8000/api/health

---

## 9. Test Scenarios Summary

All **6 mandatory capstone scenarios** were executed live against FastAPI + SQLite + Policy RAG + `gemini-3.5-flash-lite`. Full inputs, agent traces, API outputs, and Pass/Fail results are documented in **[tests/test_cases.md](tests/test_cases.md)**:

1. **Normal Use Case:** Standard pothole report → `Roads & Infrastructure`, `Medium` priority, `48h` SLA.
2. **Alternative Scenario:** AI Civic Assistant policy Q&A (`gemini+rag` with citations) → Auto-Fill intent → Tracking lookup.
3. **Duplicate Detection & Upvote Escalation:** Open duplicate match found (`SCG-2026-1048`) → Upvoting `SCG-2026-1043` to `5` auto-escalates priority to `Critical`.
4. **Missing / Incomplete Information:** Minimal `"Road issue"` report → Agent 4 flags `hitlRequired = true` for supervisor clarification.
5. **Invalid Input / Unknown ID:** Lookup of `SCG-2026-9999` → graceful HTTP `404` without crashing.
6. **High-Risk Safety Escalation (HITL):** `"Exposed live electric wire in flooded road near school"` → escalated to `Critical` (`12h` SLA) + `hitlRequired = true` → Supervisor approves dispatch via HITL workflow.

---

## 10. Responsible AI Principles

- **Human Oversight (HITL):** High-risk, ambiguous, duplicate, or low-confidence cases are never auto-dispatched without human supervisor approval.
- **Transparency & Explainability:** Every automated triage decision exposes its full 4-agent execution trace, confidence score, and exact `municipal_sla_policy.md` citation.
- **Safety Floors:** Deterministic keyword guardrails prevent any LLM response from downgrading critical public-safety hazards.
- **Graceful Degradation:** Missing keys, network interruptions, or rate limits trigger policy-grounded fallback reasoning rather than crashing citizen workflows.
- **Data Minimization & Local Privacy:** No personal phone numbers, Aadhaar IDs, or payment details are collected; API keys live strictly in `.env` (excluded via `.gitignore`).

---

## 11. Known Limitations & Future Improvements

### Known Limitations
- Admin authentication uses client-side `sessionStorage` (`admin@civicpulse.gov` / `admin123`) rather than server-side JWT/OAuth2.
- Policy RAG uses TF-IDF lexical similarity on a single municipal policy markdown file rather than dense vector embeddings.
- SQLite is single-node local storage suitable for evaluation and capstone demos rather than multi-region municipal scale.
- Voice input relies on browser support for the Web Speech API (best in Chrome/Edge).

### Future Improvements
- Role-based access control (RBAC) with JWT authentication for ward officers, zone engineers, and commissioners.
- Upgrade database to PostgreSQL + PostGIS for true radius-based geospatial duplicate clustering.
- Replace TF-IDF retrieval with Gemini embeddings (`text-embedding-004`) + FAISS/pgvector across multi-department bylaws.
- Add automated SMS/WhatsApp/email status alerts and SLA breach push notifications to field crews.
- Introduce real-time streaming agent traces over WebSockets and multilingual voice intake (Hindi, Gujarati, Marathi, etc.).
