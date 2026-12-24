# Municipal Civic Grievance Operations & SLA Policy (v2.4)

## 1. Purpose & Governance Scope
This policy governs intake, automated triage, department routing, Service Level Agreement (SLA) response timelines, community upvote escalation, and human-in-the-loop (HITL) oversight for all citizen grievances filed through the CivicPulse municipal operations platform.

## 2. SLA Priority Tiers & Response Deadlines
Every grievance is assigned one of four binding SLA priority tiers immediately upon registration:

- **Critical Tier (12 Hours SLA):** Immediate threats to human life, public health, schools, hospitals, or active infrastructure collapse. Triggers mandatory rapid-response dispatch and immediate supervisor notification.
- **High Tier (24 Hours SLA):** Essential service disruptions affecting multiple households, major arterial road hazards, water leaks, blocked drains, or slippery walkways near public transit hubs.
- **Medium Tier (48 Hours SLA):** Standard maintenance items such as overflowing community bins, isolated streetlight outages, minor pavement damage, or localized sanitation backlogs.
- **Low Tier (72 Hours SLA):** Non-hazardous civic upkeep requests such as faded signage, minor curb cracks, preventive resurfacing, or routine collection schedule deviations.

## 3. Critical Safety Keyword Triggers
The SLA Priority Agent must escalate any grievance to **Critical (12h SLA)** when the description or image triage identifies:
- Active electrical hazards: `live wire`, `electrocution`, `sparks`, exposed transformer cables.
- Flooding & structural collapse: `flood`, `flooding`, `sinkhole`, `collapsed`, `open manhole`.
- Acute health/safety exposure: `sewage`, `burst` water main, `fire`, `gas leak`, `accident`, `danger`, `emergency`.
- Sensitive proximity zones: issues directly adjacent to a `hospital`, clinic, or `school` entrance.

## 4. Department Routing Matrix
Grievances are mapped to the responsible municipal division according to primary category:
- **Garbage:** `Sanitation & Waste` — bin overflow, missed collection routes, illegal dumping, littering.
- **Road and Potholes:** `Roads & Infrastructure` — potholes, asphalt cracking, damaged footpath curb tiles.
- **Water Supply:** `Water Works` — low morning pressure, pipeline seepage, burst mains, contaminated supply.
- **Drainage:** `Stormwater & Drainage` — blocked grates, silt buildup, sewage backups, broken covers.
- **Waterlogging:** `Stormwater & Drainage` — standing water on roads, subway/metro ramps, pedestrian flooding.
- **Streetlights:** `Street Lighting & Power` — dark poles, flickering LEDs, relay contactor faults, damaged wiring.
- **Other:** `Municipal Operations` — directional signage, parks upkeep, general civic infrastructure.

## 5. Duplicate Detection & Community Upvote Escalation
To eliminate duplicate field dispatches and prioritize high-impact civic pain points:
- Before creating a new ticket, the system queries open complaints sharing the same category and overlapping street or landmark keywords.
- Citizens are encouraged to **Upvote (+1)** an existing matching report instead of creating duplicates.
- **Automatic Escalation Rule:** Whenever an open ticket reaches **5 or more citizen upvotes**, its priority automatically escalates by one tier (`Low → Medium → High → Critical`) and the SLA deadline is recalculated accordingly.

## 6. Evidence Verification & Multimodal Intake
Uploading photographic evidence accelerates accurate department routing and reduces site-inspection visits:
- Complaints describing source ambiguity (e.g., standing water from rain vs. underground pipeline burst) without an image may be placed into `Info Requested` status pending daytime photographic confirmation.
- Image uploads are inspected during triage to confirm visible hazard severity (pothole depth, waste volume, water accumulation, lighting damage).

## 7. Human-in-the-Loop (HITL) Approval Rules
Automated agents assist municipal staff but do **not** autonomously close tickets or dispatch heavy emergency crews without oversight. A grievance must be flagged `hitl_required = true` for supervisor review whenever:
- Priority is **Critical (12h SLA)** requiring urgent resource allocation.
- Triage classification confidence falls below **80%**.
- A strong **duplicate conflict** is detected with an existing open ticket.
- The complaint enters **SLA Breached** status (past deadline) or lacks crucial visual evidence for source determination.

## 8. Officer Assignment, Resolution Notes & Citizen Rating
- Field dispatch requires recording an **Assigned Officer** (e.g., zone engineer or maintenance squad).
- Before closing a ticket as `Resolved`, staff must provide a concise **Resolution Note** describing the corrective action completed.
- Citizens can submit a **1–5 Star Satisfaction Rating** and optional feedback after closure. Average rating feeds directly into the Executive Command Centre KPI dashboard to audit department responsiveness.
