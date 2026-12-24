/* ==========================================================================
   CivicPulse — Shared Core JavaScript
   Handles: Theme System (Light/Dark/System), Navigation, Toasts, Modals,
            Auto-Priority & SLA Engine, Upvoting, Ratings & Local Data Store.
   ========================================================================== */

(function () {
  'use strict';

  const STORAGE_KEYS = {
    THEME: 'civicpulse_theme',
    COMPLAINTS: 'civicpulse_complaints_v2',
    SETTINGS: 'civicpulse_admin_settings_v1',
    ADMIN_AUTH: 'civicpulse_admin_auth'
  };

  const DEFAULT_COORDS = [77.2167, 28.6229]; // Central New Delhi fallback

  /* ------------------------------------------------------------------------
     1. Category Routing, Priority Hierarchy & SLA Rules
     ------------------------------------------------------------------------ */
  const CATEGORY_DEPT_MAP = {
    'Garbage': 'Sanitation & Waste',
    'Road and Potholes': 'Roads & Infrastructure',
    'Water Supply': 'Water Works',
    'Drainage': 'Stormwater & Drainage',
    'Streetlights': 'Street Lighting & Power',
    'Waterlogging': 'Stormwater & Drainage',
    'Other': 'Municipal Operations'
  };

  const CATEGORY_PRIORITY_MAP = {
    'Waterlogging': 'High',
    'Water Supply': 'High',
    'Drainage': 'High',
    'Road and Potholes': 'Medium',
    'Streetlights': 'Medium',
    'Garbage': 'Medium',
    'Other': 'Low'
  };

  const PRIORITY_ORDER = ['Low', 'Medium', 'High', 'Critical'];

  const SLA_HOURS_MAP = {
    'Critical': 12,
    'High': 24,
    'Medium': 48,
    'Low': 72
  };

  const CRITICAL_KEYWORDS = [
    'live wire', 'flood', 'flooded', 'flooding', 'accident', 'hospital',
    'school', 'burst', 'sewage', 'fire', 'danger', 'dangerous', 'emergency',
    'collapsed', 'open manhole', 'electrocution', 'sinkhole'
  ];

  const HIGH_KEYWORDS = [
    'leak', 'leakage', 'blocked', 'overflow', 'overflowing', 'slippery',
    'highway', 'no water', 'outage', 'dark', 'deep pothole', 'broken main', 'hazard'
  ];

  function detectPriority(category, description) {
    const text = String(description || '').toLowerCase();
    const matchedCritical = CRITICAL_KEYWORDS.filter((kw) => text.includes(kw));
    if (matchedCritical.length > 0) {
      return {
        priority: 'Critical',
        slaHours: SLA_HOURS_MAP.Critical,
        reason: `Urgency keywords detected: ${matchedCritical.slice(0, 3).map((k) => `"${k}"`).join(', ')}`
      };
    }

    const matchedHigh = HIGH_KEYWORDS.filter((kw) => text.includes(kw));
    if (matchedHigh.length > 0) {
      return {
        priority: 'High',
        slaHours: SLA_HOURS_MAP.High,
        reason: `Elevated risk keywords detected: ${matchedHigh.slice(0, 3).map((k) => `"${k}"`).join(', ')}`
      };
    }

    const base = CATEGORY_PRIORITY_MAP[category] || 'Medium';
    return {
      priority: base,
      slaHours: SLA_HOURS_MAP[base] || 48,
      reason: `Assigned from category baseline (${category}).`
    };
  }

  function hoursFromNow(hours) {
    return new Date(Date.now() + hours * 3600 * 1000).toISOString();
  }

  function buildSeedComplaints() {
    return [
      {
        id: 'SCG-2026-1048',
        title: 'Sewage overflow near district school gate',
        category: 'Drainage',
        description: 'Open drain has backed up with sewage right beside the primary school entrance, forcing students onto the main carriageway during morning arrival.',
        location: 'Connaught Place Outer Circle',
        landmark: 'Near North Market School Gate',
        coords: [77.2195, 28.6328],
        department: 'Stormwater & Drainage',
        priority: 'Critical',
        slaHours: 12,
        slaDeadline: hoursFromNow(-6), // Breached
        status: 'Pending',
        upvotes: 9,
        assignedOfficer: '',
        resolutionNote: '',
        rating: null,
        submittedAt: hoursFromNow(-18),
        updatedAt: hoursFromNow(-18),
        evidenceDataUrl: null,
        aiAnalysis: {
          recommendedCategory: 'Drainage',
          confidence: '97%',
          duplicateStatus: 'No duplicate found',
          recommendedDepartment: 'Stormwater & Drainage',
          recommendedPriority: 'Critical',
          summary: 'Urgency signals ("sewage", "school") escalated ticket to a 12-hour Critical SLA.'
        },
        timeline: [
          { step: 'Complaint Registered', date: hoursFromNow(-18), note: 'Logged via Citizen Portal with high-impact location details.', done: true },
          { step: 'AI Triage & Auto-Priority', date: hoursFromNow(-17.9), note: 'Classified as Critical (12h SLA) and routed to Stormwater & Drainage.', done: true },
          { step: 'Admin Review', date: null, note: 'Immediate dispatch review required — SLA breached.', done: false, current: true },
          { step: 'Department Action', date: null, note: 'Pending officer assignment.', done: false },
          { step: 'Resolved & Closed', date: null, note: 'Completion update will appear here.', done: false }
        ]
      },
      {
        id: 'SCG-2026-1047',
        title: 'Deep pothole slowing evening traffic',
        category: 'Road and Potholes',
        description: 'A wide pothole has developed on the left lane close to the pedestrian crossing, making braking dangerous for two-wheelers during peak hours.',
        location: 'Janpath Road Junction',
        landmark: 'Opposite Central Bus Shelter',
        coords: [77.2182, 28.6215],
        department: 'Roads & Infrastructure',
        priority: 'High',
        slaHours: 24,
        slaDeadline: hoursFromNow(-4), // Breached
        status: 'In Progress',
        upvotes: 6,
        assignedOfficer: 'R. Sharma (Zone B)',
        resolutionNote: 'Cold-mix asphalt unit dispatched; lane cones placed for evening safety.',
        rating: null,
        submittedAt: hoursFromNow(-28),
        updatedAt: hoursFromNow(-3),
        evidenceDataUrl: null,
        aiAnalysis: {
          recommendedCategory: 'Road and Potholes',
          confidence: '96%',
          duplicateStatus: 'Related nearby: SCG-2026-1039',
          recommendedDepartment: 'Roads & Infrastructure',
          recommendedPriority: 'High',
          summary: 'Safety hazard terms ("pothole", "dangerous") and 6 citizen upvotes prioritized this repair.'
        },
        timeline: [
          { step: 'Complaint Registered', date: hoursFromNow(-28), note: 'Logged with road junction coordinates.', done: true },
          { step: 'AI Triage & Auto-Priority', date: hoursFromNow(-27.9), note: 'Escalated to High priority (24h SLA).', done: true },
          { step: 'Admin Review', date: hoursFromNow(-22), note: 'Assigned to R. Sharma (Zone B).', done: true },
          { step: 'Department Action', date: hoursFromNow(-3), note: 'Cold-mix asphalt unit dispatched; lane cones placed for evening safety.', done: false, current: true },
          { step: 'Resolved & Closed', date: null, note: 'Awaiting post-patch inspection.', done: false }
        ]
      },
      {
        id: 'SCG-2026-1046',
        title: 'Streetlight outage along park walkway',
        category: 'Streetlights',
        description: 'Three consecutive LED streetlight poles along the evening walking stretch are not turning on after sunset.',
        location: 'Lodhi Garden Perimeter',
        landmark: 'East Gate Walkway',
        coords: [77.2248, 28.5931],
        department: 'Street Lighting & Power',
        priority: 'Medium',
        slaHours: 48,
        slaDeadline: hoursFromNow(-96),
        status: 'Resolved',
        upvotes: 4,
        assignedOfficer: 'A. Verma (Lighting South)',
        resolutionNote: 'Replaced faulty dusk-to-dawn relay contactor and verified all three poles are lit.',
        rating: { score: 5, feedback: 'Resolved quickly before the weekend. Thank you!', submittedAt: '2026-12-15T10:15:00Z' },
        submittedAt: '2026-12-10T18:55:00Z',
        updatedAt: '2026-12-12T16:10:00Z',
        evidenceDataUrl: null,
        aiAnalysis: {
          recommendedCategory: 'Streetlights',
          confidence: '98%',
          duplicateStatus: 'No duplicate found',
          recommendedDepartment: 'Street Lighting & Power',
          recommendedPriority: 'Medium',
          summary: 'Matches electrical pole maintenance queue.'
        },
        timeline: [
          { step: 'Complaint Registered', date: '2026-12-10T18:55:00Z', note: 'Evening visibility issue reported.', done: true },
          { step: 'AI Triage & Auto-Priority', date: '2026-12-10T18:56:00Z', note: 'Routed to Street Lighting & Power (48h SLA).', done: true },
          { step: 'Admin Review', date: '2026-12-11T09:30:00Z', note: 'Assigned to A. Verma (Lighting South).', done: true },
          { step: 'Department Action', date: '2026-12-12T14:40:00Z', note: 'Faulty relay contactor replaced.', done: true },
          { step: 'Resolved & Closed', date: '2026-12-12T16:10:00Z', note: 'Replaced faulty dusk-to-dawn relay contactor and verified all three poles are lit.', done: true }
        ]
      },
      {
        id: 'SCG-2026-1045',
        title: 'Low drinking water pressure in morning',
        category: 'Water Supply',
        description: 'Residential block C has received very low water pressure during the 6 AM to 8 AM supply window for three days.',
        location: 'Karol Bagh Block C',
        landmark: 'Behind Community Clinic',
        coords: [77.1905, 28.6512],
        department: 'Water Works',
        priority: 'High',
        slaHours: 24,
        slaDeadline: hoursFromNow(3.5), // At Risk
        status: 'In Progress',
        upvotes: 7,
        assignedOfficer: 'M. Nair (Water Zone W)',
        resolutionNote: 'Distribution valve inspection underway; temporary tanker stand-by arranged.',
        rating: null,
        submittedAt: hoursFromNow(-20.5),
        updatedAt: hoursFromNow(-4),
        evidenceDataUrl: null,
        aiAnalysis: {
          recommendedCategory: 'Water Supply',
          confidence: '95%',
          duplicateStatus: 'No duplicate found',
          recommendedDepartment: 'Water Works',
          recommendedPriority: 'High',
          summary: 'Essential utility disruption affecting multiple households.'
        },
        timeline: [
          { step: 'Complaint Registered', date: hoursFromNow(-20.5), note: 'Submitted with supply timing details.', done: true },
          { step: 'AI Triage & Auto-Priority', date: hoursFromNow(-20.4), note: 'Classified as High priority (24h SLA).', done: true },
          { step: 'Admin Review', date: hoursFromNow(-16), note: 'Assigned to M. Nair (Water Zone W).', done: true },
          { step: 'Department Action', date: hoursFromNow(-4), note: 'Distribution valve inspection underway; temporary tanker stand-by arranged.', done: false, current: true },
          { step: 'Resolved & Closed', date: null, note: 'Awaiting morning flow verification.', done: false }
        ]
      },
      {
        id: 'SCG-2026-1044',
        title: 'Blocked roadside stormwater drain',
        category: 'Drainage',
        description: 'Dry leaves and construction silt have clogged the corner drain grate, raising overflow risk near the bus stop.',
        location: 'Gole Market Circle',
        landmark: 'East Corner Crossing',
        coords: [77.2044, 28.6335],
        department: 'Stormwater & Drainage',
        priority: 'High',
        slaHours: 24,
        slaDeadline: hoursFromNow(5), // At Risk
        status: 'Pending',
        upvotes: 3,
        assignedOfficer: '',
        resolutionNote: '',
        rating: null,
        submittedAt: hoursFromNow(-19),
        updatedAt: hoursFromNow(-19),
        evidenceDataUrl: null,
        aiAnalysis: {
          recommendedCategory: 'Drainage',
          confidence: '92%',
          duplicateStatus: 'No duplicate found',
          recommendedDepartment: 'Stormwater & Drainage',
          recommendedPriority: 'High',
          summary: 'Preventive drainage clearance flagged before peak congestion.'
        },
        timeline: [
          { step: 'Complaint Registered', date: hoursFromNow(-19), note: 'Citizen logged blockage location.', done: true },
          { step: 'AI Triage & Auto-Priority', date: hoursFromNow(-18.9), note: 'Recommended Stormwater & Drainage (24h SLA).', done: true },
          { step: 'Admin Review', date: null, note: 'Pending administrator review.', done: false, current: true },
          { step: 'Department Action', date: null, note: 'Not yet assigned.', done: false },
          { step: 'Resolved & Closed', date: null, note: 'Pending clearance.', done: false }
        ]
      },
      {
        id: 'SCG-2026-1043',
        title: 'Standing water near metro exit ramp',
        category: 'Waterlogging',
        description: 'Water collects near the pedestrian ramp outside Exit Gate 2 after nearby line flushing, making the walkway slippery.',
        location: 'Rajiv Chowk Sector',
        landmark: 'Exit Gate 2 Ramp',
        coords: [77.2167, 28.6315],
        department: 'Stormwater & Drainage',
        priority: 'High',
        slaHours: 24,
        slaDeadline: hoursFromNow(14), // On Track
        status: 'Info Requested',
        upvotes: 4,
        assignedOfficer: 'S. Iyer (Central Squad)',
        resolutionNote: 'Requested a clear daytime photo to confirm drain grate vs. utility line source.',
        rating: null,
        submittedAt: hoursFromNow(-10),
        updatedAt: hoursFromNow(-2),
        evidenceDataUrl: null,
        aiAnalysis: {
          recommendedCategory: 'Waterlogging',
          confidence: '89%',
          duplicateStatus: 'No duplicate found',
          recommendedDepartment: 'Stormwater & Drainage',
          recommendedPriority: 'High',
          summary: 'Location photo requested to distinguish drain overflow vs. pipe leak.'
        },
        timeline: [
          { step: 'Complaint Registered', date: hoursFromNow(-10), note: 'Submitted without image evidence.', done: true },
          { step: 'AI Triage & Auto-Priority', date: hoursFromNow(-9.9), note: 'Routed to Stormwater & Drainage (24h SLA).', done: true },
          { step: 'Admin Review', date: hoursFromNow(-2), note: 'Requested clearer landmark photo from reporter.', done: false, current: true },
          { step: 'Department Action', date: null, note: 'On hold pending clarification.', done: false },
          { step: 'Resolved & Closed', date: null, note: 'Pending resolution.', done: false }
        ]
      },
      {
        id: 'SCG-2026-1042',
        title: 'Overflowing community waste bin',
        category: 'Garbage',
        description: 'The roadside waste collection bin near the market lane needs clearance as litter is spilling onto the footpath.',
        location: 'Mandi House Road',
        landmark: 'Near Public Library Gate',
        coords: [77.2342, 28.6256],
        department: 'Sanitation & Waste',
        priority: 'Medium',
        slaHours: 48,
        slaDeadline: hoursFromNow(36), // On Track
        status: 'Pending',
        upvotes: 2,
        assignedOfficer: '',
        resolutionNote: '',
        rating: null,
        submittedAt: hoursFromNow(-12),
        updatedAt: hoursFromNow(-12),
        evidenceDataUrl: null,
        aiAnalysis: {
          recommendedCategory: 'Garbage',
          confidence: '94%',
          duplicateStatus: 'No duplicate found',
          recommendedDepartment: 'Sanitation & Waste',
          recommendedPriority: 'Medium',
          summary: 'Routine compactor clearance scheduled inside 48-hour SLA.'
        },
        timeline: [
          { step: 'Complaint Registered', date: hoursFromNow(-12), note: 'Reported via Citizen Portal.', done: true },
          { step: 'AI Triage & Auto-Priority', date: hoursFromNow(-11.9), note: 'Suggested Sanitation & Waste (48h SLA).', done: true },
          { step: 'Admin Review', date: null, note: 'Awaiting dispatch slot.', done: false, current: true },
          { step: 'Department Action', date: null, note: 'Pending assignment.', done: false },
          { step: 'Resolved & Closed', date: null, note: 'Pending clearance.', done: false }
        ]
      },
      {
        id: 'SCG-2026-1041',
        title: 'Irregular morning garbage pickup',
        category: 'Garbage',
        description: 'Door-to-door collection vehicle skipped Lane 4 twice this week causing temporary waste buildup.',
        location: 'Lajpat Nagar Sector 2',
        landmark: 'Lane 4 Corner Shop',
        coords: [77.2432, 28.5677],
        department: 'Sanitation & Waste',
        priority: 'Low',
        slaHours: 72,
        slaDeadline: '2026-11-27T09:45:00Z',
        status: 'Resolved',
        upvotes: 3,
        assignedOfficer: 'P. Kulkarni (Sanitation S)',
        resolutionNote: 'Route supervisor updated driver checklist and confirmed daily 7:30 AM pickup.',
        rating: { score: 4, feedback: 'Pickup resumed properly the next morning.', submittedAt: '2026-11-28T08:00:00Z' },
        submittedAt: '2026-11-24T09:45:00Z',
        updatedAt: '2026-11-26T15:00:00Z',
        evidenceDataUrl: null,
        aiAnalysis: {
          recommendedCategory: 'Garbage',
          confidence: '93%',
          duplicateStatus: 'No duplicate found',
          recommendedDepartment: 'Sanitation & Waste',
          recommendedPriority: 'Low',
          summary: 'Schedule deviation report for sanitation route.'
        },
        timeline: [
          { step: 'Complaint Registered', date: '2026-11-24T09:45:00Z', note: 'Schedule complaint logged.', done: true },
          { step: 'AI Triage & Auto-Priority', date: '2026-11-24T09:46:00Z', note: 'Routed to Sanitation & Waste (72h SLA).', done: true },
          { step: 'Admin Review', date: '2026-11-25T10:15:00Z', note: 'Assigned to P. Kulkarni (Sanitation S).', done: true },
          { step: 'Department Action', date: '2026-11-26T08:30:00Z', note: 'Route schedule corrected and audited.', done: true },
          { step: 'Resolved & Closed', date: '2026-11-26T15:00:00Z', note: 'Route supervisor updated driver checklist and confirmed daily 7:30 AM pickup.', done: true }
        ]
      },
      {
        id: 'SCG-2026-1040',
        title: 'Faded public signage board',
        category: 'Other',
        description: 'The directional road sign near the municipal park turning is heavily faded and hard to read at night.',
        location: 'Chanakyapuri Avenue',
        landmark: 'Near West Roundabout',
        coords: [77.1855, 28.5982],
        department: 'Municipal Operations',
        priority: 'Low',
        slaHours: 72,
        slaDeadline: hoursFromNow(58), // On Track
        status: 'Pending',
        upvotes: 1,
        assignedOfficer: '',
        resolutionNote: '',
        rating: null,
        submittedAt: hoursFromNow(-14),
        updatedAt: hoursFromNow(-14),
        evidenceDataUrl: null,
        aiAnalysis: {
          recommendedCategory: 'Other',
          confidence: '84%',
          duplicateStatus: 'No duplicate found',
          recommendedDepartment: 'Municipal Operations',
          recommendedPriority: 'Low',
          summary: 'General civic signage upkeep; no immediate safety obstruction.'
        },
        timeline: [
          { step: 'Complaint Registered', date: hoursFromNow(-14), note: 'Logged for general maintenance.', done: true },
          { step: 'AI Triage & Auto-Priority', date: hoursFromNow(-13.9), note: 'Suggested Municipal Operations (72h SLA).', done: true },
          { step: 'Admin Review', date: null, note: 'Awaiting review.', done: false, current: true },
          { step: 'Department Action', date: null, note: 'Pending assignment.', done: false },
          { step: 'Resolved & Closed', date: null, note: 'Pending update.', done: false }
        ]
      },
      {
        id: 'SCG-2026-1039',
        title: 'Minor road edge cracking',
        category: 'Road and Potholes',
        description: 'Surface cracks are widening along the outer edge of the approach road near the parking exit.',
        location: 'Janpath Road North',
        landmark: 'Near Parking Exit B',
        coords: [77.2179, 28.6242],
        department: 'Roads & Infrastructure',
        priority: 'Low',
        slaHours: 72,
        slaDeadline: hoursFromNow(46), // On Track
        status: 'In Progress',
        upvotes: 2,
        assignedOfficer: 'R. Sharma (Zone B)',
        resolutionNote: 'Bundled with Janpath resurfacing work order for material efficiency.',
        rating: null,
        submittedAt: hoursFromNow(-26),
        updatedAt: hoursFromNow(-8),
        evidenceDataUrl: null,
        aiAnalysis: {
          recommendedCategory: 'Road and Potholes',
          confidence: '91%',
          duplicateStatus: 'Related nearby: SCG-2026-1047',
          recommendedDepartment: 'Roads & Infrastructure',
          recommendedPriority: 'Low',
          summary: 'Preventive resurfacing recommended alongside nearby pothole repair.'
        },
        timeline: [
          { step: 'Complaint Registered', date: hoursFromNow(-26), note: 'Submitted with location notes.', done: true },
          { step: 'AI Triage & Auto-Priority', date: hoursFromNow(-25.9), note: 'Routed to Roads & Infrastructure (72h SLA).', done: true },
          { step: 'Admin Review', date: hoursFromNow(-20), note: 'Grouped with Janpath maintenance batch.', done: true },
          { step: 'Department Action', date: hoursFromNow(-8), note: 'Bundled with Janpath resurfacing work order for material efficiency.', done: false, current: true },
          { step: 'Resolved & Closed', date: null, note: 'Pending completion.', done: false }
        ]
      },
      {
        id: 'SCG-2026-1038',
        title: 'Water pipeline seepage near curb',
        category: 'Water Supply',
        description: 'Continuous clean water seepage observed along the curb joint outside the community hall.',
        location: 'Patel Nagar East',
        landmark: 'Outside Community Hall',
        coords: [77.1715, 28.6458],
        department: 'Water Works',
        priority: 'High',
        slaHours: 24,
        slaDeadline: '2026-11-13T07:50:00Z',
        status: 'Resolved',
        upvotes: 5,
        assignedOfficer: 'K. Mehta (Pipeline Crew)',
        resolutionNote: 'Excavated curb joint, replaced gasket collar, and restored pressure test.',
        rating: { score: 5, feedback: 'Saved a lot of wasted water—great response time.', submittedAt: '2026-11-14T11:20:00Z' },
        submittedAt: '2026-11-12T07:50:00Z',
        updatedAt: '2026-11-13T06:40:00Z',
        evidenceDataUrl: null,
        aiAnalysis: {
          recommendedCategory: 'Water Supply',
          confidence: '97%',
          duplicateStatus: 'No duplicate found',
          recommendedDepartment: 'Water Works',
          recommendedPriority: 'High',
          summary: 'Active leakage indicator prioritized for water conservation.'
        },
        timeline: [
          { step: 'Complaint Registered', date: '2026-11-12T07:50:00Z', note: 'Reported early morning.', done: true },
          { step: 'AI Triage & Auto-Priority', date: '2026-11-12T07:51:00Z', note: 'High priority leak alert (24h SLA).', done: true },
          { step: 'Admin Review', date: '2026-11-12T10:10:00Z', note: 'Assigned to K. Mehta (Pipeline Crew).', done: true },
          { step: 'Department Action', date: '2026-11-12T22:25:00Z', note: 'Joint gasket collar replaced.', done: true },
          { step: 'Resolved & Closed', date: '2026-11-13T06:40:00Z', note: 'Excavated curb joint, replaced gasket collar, and restored pressure test.', done: true }
        ]
      },
      {
        id: 'SCG-2026-1037',
        title: 'Flickering streetlight pole #14',
        category: 'Streetlights',
        description: 'Streetlight pole #14 near the cycle lane flickers intermittently every few minutes during evening hours.',
        location: 'India Gate Radial Road',
        landmark: 'Cycle Lane Pole #14',
        coords: [77.2295, 28.6129],
        department: 'Street Lighting & Power',
        priority: 'Low',
        slaHours: 72,
        slaDeadline: '2026-10-22T19:15:00Z',
        status: 'Resolved',
        upvotes: 2,
        assignedOfficer: 'A. Verma (Lighting South)',
        resolutionNote: 'Swapped LED driver module on Pole #14 and tested overnight cycle.',
        rating: { score: 4, feedback: 'Fixed cleanly; cycle path feels safer now.', submittedAt: '2026-10-23T09:10:00Z' },
        submittedAt: '2026-10-19T19:15:00Z',
        updatedAt: '2026-10-21T15:50:00Z',
        evidenceDataUrl: null,
        aiAnalysis: {
          recommendedCategory: 'Streetlights',
          confidence: '95%',
          duplicateStatus: 'No duplicate found',
          recommendedDepartment: 'Street Lighting & Power',
          recommendedPriority: 'Low',
          summary: 'Intermittent driver fault on single fixture.'
        },
        timeline: [
          { step: 'Complaint Registered', date: '2026-10-19T19:15:00Z', note: 'Pole number supplied.', done: true },
          { step: 'AI Triage & Auto-Priority', date: '2026-10-19T19:16:00Z', note: 'Assigned to lighting team (72h SLA).', done: true },
          { step: 'Admin Review', date: '2026-10-20T09:05:00Z', note: 'Assigned to A. Verma (Lighting South).', done: true },
          { step: 'Department Action', date: '2026-10-21T11:40:00Z', note: 'LED driver module replaced.', done: true },
          { step: 'Resolved & Closed', date: '2026-10-21T15:50:00Z', note: 'Swapped LED driver module on Pole #14 and tested overnight cycle.', done: true }
        ]
      }
    ];
  }

  // Monthly trends baseline (Jul–Nov historical + Dec combined dynamically)
  const MONTHLY_TREND_BASE = [
    { label: 'Jul', submitted: 42, resolved: 36 },
    { label: 'Aug', submitted: 58, resolved: 49 },
    { label: 'Sep', submitted: 51, resolved: 46 },
    { label: 'Oct', submitted: 47, resolved: 44 },
    { label: 'Nov', submitted: 63, resolved: 57 }
  ];

  /* ------------------------------------------------------------------------
     2. Theme Manager (Light, Dark & System Preference)
     ------------------------------------------------------------------------ */
  const THEME_ICONS = {
    light: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32l1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>',
    dark: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>',
    system: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="14" x="2" y="3" rx="2"/><path d="M8 21h8m-4-4v4"/></svg>'
  };

  const CivicTheme = {
    getPreference() {
      const saved = localStorage.getItem(STORAGE_KEYS.THEME);
      return ['light', 'dark', 'system'].includes(saved) ? saved : 'system';
    },

    resolve(pref) {
      if (pref === 'light' || pref === 'dark') return pref;
      return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    },

    getActive() {
      return document.documentElement.getAttribute('data-theme') || this.resolve(this.getPreference());
    },

    apply(pref, persist = true) {
      const mode = ['light', 'dark', 'system'].includes(pref) ? pref : 'system';
      if (persist) localStorage.setItem(STORAGE_KEYS.THEME, mode);
      const resolved = this.resolve(mode);
      document.documentElement.setAttribute('data-theme', resolved);
      this.syncUI(mode, resolved);
      window.dispatchEvent(new CustomEvent('civic:themechange', { detail: { mode, resolved } }));
    },

    syncUI(mode, resolved) {
      document.querySelectorAll('[data-theme-icon]').forEach((el) => {
        el.innerHTML = resolved === 'dark' ? THEME_ICONS.dark : THEME_ICONS.light;
      });
      document.querySelectorAll('[data-theme-toggle]').forEach((btn) => {
        btn.setAttribute('title', `Theme: ${mode.charAt(0).toUpperCase() + mode.slice(1)}`);
        btn.setAttribute('aria-label', `Change theme (current: ${mode})`);
      });
      document.querySelectorAll('[data-theme-choice]').forEach((btn) => {
        const isActive = btn.getAttribute('data-theme-choice') === mode;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-pressed', String(isActive));
      });
    },

    init() {
      this.apply(this.getPreference(), false);

      if (window.matchMedia) {
        const mq = window.matchMedia('(prefers-color-scheme: dark)');
        const onChange = () => {
          if (this.getPreference() === 'system') this.apply('system', false);
        };
        if (mq.addEventListener) mq.addEventListener('change', onChange);
        else if (mq.addListener) mq.addListener(onChange);
      }

      document.querySelectorAll('.theme-menu').forEach((menu) => {
        const trigger = menu.querySelector('[data-theme-toggle]');
        if (!trigger) return;
        trigger.addEventListener('click', (e) => {
          e.stopPropagation();
          const isOpen = menu.classList.toggle('open');
          trigger.setAttribute('aria-expanded', String(isOpen));
        });
      });

      document.querySelectorAll('[data-theme-choice]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const choice = btn.getAttribute('data-theme-choice');
          this.apply(choice, true);
          document.querySelectorAll('.theme-menu.open').forEach((m) => {
            m.classList.remove('open');
            const t = m.querySelector('[data-theme-toggle]');
            if (t) t.setAttribute('aria-expanded', 'false');
          });
          CivicUI.toast(`Theme set to ${choice.charAt(0).toUpperCase() + choice.slice(1)} mode.`, 'info');
        });
      });

      document.addEventListener('click', () => {
        document.querySelectorAll('.theme-menu.open').forEach((m) => {
          m.classList.remove('open');
          const t = m.querySelector('[data-theme-toggle]');
          if (t) t.setAttribute('aria-expanded', 'false');
        });
      });
    }
  };

  /* ------------------------------------------------------------------------
     3. Location Token Matching Helper (for Live Duplicate Detection)
     ------------------------------------------------------------------------ */
  const STOP_WORDS = new Set([
    'the', 'and', 'for', 'near', 'opp', 'opposite', 'road', 'street', 'lane',
    'marg', 'avenue', 'circle', 'main', 'area', 'sector', 'block', 'gate', 'in', 'at', 'of', 'on'
  ]);

  function tokenizeLocation(str) {
    return String(str || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !STOP_WORDS.has(t));
  }

  /* ------------------------------------------------------------------------
     4. SLA Status Calculation Engine
     ------------------------------------------------------------------------ */
  function getSlaInfo(complaint) {
    if (!complaint) {
      return { key: 'on-track', label: 'On Track', sortRank: 2, detail: '' };
    }
    if (complaint.status === 'Resolved') {
      return { key: 'met', label: 'Met', sortRank: 1, detail: 'Closed within SLA tracking' };
    }
    const deadlineMs = complaint.slaDeadline ? new Date(complaint.slaDeadline).getTime() : NaN;
    if (Number.isNaN(deadlineMs)) {
      return { key: 'on-track', label: 'On Track', sortRank: 2, detail: '' };
    }
    const hoursLeft = (deadlineMs - Date.now()) / 3600000;
    if (hoursLeft < 0) {
      const overdue = Math.abs(Math.round(hoursLeft));
      return { key: 'breached', label: 'Breached', sortRank: 4, detail: `${overdue}h overdue` };
    }
    if (hoursLeft <= 6) {
      return { key: 'at-risk', label: 'At Risk', sortRank: 3, detail: `${hoursLeft.toFixed(1)}h left` };
    }
    return { key: 'on-track', label: 'On Track', sortRank: 2, detail: `${Math.round(hoursLeft)}h left` };
  }

  /* ------------------------------------------------------------------------
     5. CivicStore (localStorage v2)
     ------------------------------------------------------------------------ */
  const CivicStore = {
    CATEGORY_DEPT_MAP,
    CATEGORY_PRIORITY_MAP,
    PRIORITY_ORDER,
    SLA_HOURS_MAP,
    MONTHLY_TREND_BASE,
    DEFAULT_COORDS,
    STORAGE_KEYS,
    detectPriority,
    getSlaInfo,

    getComplaints() {
      try {
        const raw = localStorage.getItem(STORAGE_KEYS.COMPLAINTS);
        if (!raw) {
          const seeded = buildSeedComplaints();
          localStorage.setItem(STORAGE_KEYS.COMPLAINTS, JSON.stringify(seeded));
          return seeded;
        }
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      } catch (err) {
        console.warn('Could not read complaints from localStorage:', err);
      }
      return buildSeedComplaints();
    },

    saveComplaints(list) {
      try {
        localStorage.setItem(STORAGE_KEYS.COMPLAINTS, JSON.stringify(list));
        return true;
      } catch (err) {
        console.warn('localStorage quota exceeded while saving complaints:', err);
        CivicUI.toast('Local storage is full; large image preview may not persist after reload.', 'warning');
        return false;
      }
    },

    addComplaint(payload) {
      const list = this.getComplaints();
      const maxNum = list.reduce((max, c) => {
        const m = String(c.id || '').match(/(\d+)$/);
        const n = m ? Number(m[1]) : 1000;
        return n > max ? n : max;
      }, 1048);
      const id = `SCG-2026-${maxNum + 1}`;

      const now = new Date();
      const nowIso = now.toISOString();
      const dept = CATEGORY_DEPT_MAP[payload.category] || 'Municipal Operations';
      const auto = detectPriority(payload.category, payload.description);
      const slaDeadline = new Date(now.getTime() + auto.slaHours * 3600 * 1000).toISOString();

      const validCoords = Array.isArray(payload.coords) && payload.coords.length === 2 &&
        Number.isFinite(payload.coords[0]) && Number.isFinite(payload.coords[1])
        ? [Number(payload.coords[0].toFixed(5)), Number(payload.coords[1].toFixed(5))]
        : DEFAULT_COORDS;

      const cleanDesc = payload.description.trim();
      const title = cleanDesc.slice(0, 52) + (cleanDesc.length > 52 ? '...' : '');

      const record = {
        id,
        title,
        category: payload.category,
        description: cleanDesc,
        location: payload.location.trim(),
        landmark: (payload.landmark || '').trim(),
        coords: validCoords,
        department: dept,
        priority: auto.priority,
        slaHours: auto.slaHours,
        slaDeadline,
        status: 'Pending',
        upvotes: 1,
        assignedOfficer: '',
        resolutionNote: '',
        rating: null,
        submittedAt: nowIso,
        updatedAt: nowIso,
        evidenceDataUrl: payload.evidenceDataUrl || null,
        aiAnalysis: {
          recommendedCategory: payload.category,
          confidence: auto.priority === 'Critical' ? '96%' : '92%',
          duplicateStatus: 'No duplicate detected',
          recommendedDepartment: dept,
          recommendedPriority: auto.priority,
          summary: `${auto.reason} SLA target set to ${auto.slaHours}h.`
        },
        timeline: [
          { step: 'Complaint Registered', date: nowIso, note: 'Submitted via Citizen Portal.', done: true },
          { step: 'AI Triage & Auto-Priority', date: nowIso, note: `Assigned ${auto.priority} priority (${auto.slaHours}h SLA) • Dept: ${dept}.`, done: true },
          { step: 'Admin Review', date: null, note: 'Queued for supervisor assignment.', done: false, current: true },
          { step: 'Department Action', date: null, note: 'Awaiting field crew dispatch.', done: false },
          { step: 'Resolved & Closed', date: null, note: 'Completion update will appear here.', done: false }
        ]
      };

      list.unshift(record);
      this.saveComplaints(list);
      return record;
    },

    findDuplicate(category, location) {
      if (!category) return null;
      const tokens = tokenizeLocation(location);
      if (tokens.length === 0) return null;

      const openMatches = this.getComplaints().filter((c) => c.category === category && c.status !== 'Resolved');
      for (const c of openMatches) {
        const cTokens = tokenizeLocation(`${c.location} ${c.landmark || ''}`);
        const overlap = tokens.filter((t) => cTokens.includes(t));
        if (overlap.length > 0) {
          return c;
        }
      }
      return null;
    },

    upvoteComplaint(id) {
      const list = this.getComplaints();
      const idx = list.findIndex((c) => c.id === id);
      if (idx === -1) return null;

      const target = { ...list[idx] };
      target.upvotes = (Number(target.upvotes) || 1) + 1;
      target.updatedAt = new Date().toISOString();

      let escalated = false;
      if (target.upvotes >= 5 && target.status !== 'Resolved') {
        const curIdx = PRIORITY_ORDER.indexOf(target.priority);
        if (curIdx > -1 && curIdx < PRIORITY_ORDER.length - 1) {
          const nextPrio = PRIORITY_ORDER[curIdx + 1];
          target.priority = nextPrio;
          target.slaHours = SLA_HOURS_MAP[nextPrio];
          target.slaDeadline = new Date(new Date(target.submittedAt).getTime() + target.slaHours * 3600 * 1000).toISOString();
          if (target.aiAnalysis) {
            target.aiAnalysis = {
              ...target.aiAnalysis,
              recommendedPriority: nextPrio,
              summary: `Escalated to ${nextPrio} priority after reaching ${target.upvotes} citizen upvotes.`
            };
          }
          target.timeline = [
            ...target.timeline
          ];
          const reviewIdx = target.timeline.findIndex((t) => t.current) !== -1
            ? target.timeline.findIndex((t) => t.current)
            : 1;
          target.timeline[reviewIdx] = {
            ...target.timeline[reviewIdx],
            note: `Auto-escalated to ${nextPrio} priority (${target.upvotes} upvotes).`
          };
          escalated = true;
        }
      }

      list[idx] = target;
      this.saveComplaints(list);
      return { complaint: target, escalated };
    },

    findById(rawId) {
      const target = String(rawId || '').trim().toUpperCase();
      if (!target) return null;
      return this.getComplaints().find((c) => c.id.toUpperCase() === target) || null;
    },

    updateComplaint(id, changes, timelineNote) {
      const list = this.getComplaints();
      const idx = list.findIndex((c) => c.id === id);
      if (idx === -1) return null;

      const updated = { ...list[idx], ...changes, updatedAt: new Date().toISOString() };
      const nowIso = updated.updatedAt;
      const officerSuffix = updated.assignedOfficer ? ` Officer: ${updated.assignedOfficer}.` : '';
      const combinedNote = [timelineNote, updated.resolutionNote].filter(Boolean).join(' — ');

      if (changes.status) {
        const s = changes.status;
        updated.timeline = updated.timeline.map((t, i) => {
          if (s === 'Pending') {
            if (i < 2) return { ...t, done: true, current: false };
            if (i === 2) return { ...t, done: false, current: true, note: timelineNote || 'Returned to review queue.' };
            return { ...t, done: false, current: false };
          }
          if (s === 'Info Requested') {
            if (i < 2) return { ...t, done: true, current: false };
            if (i === 2) return { ...t, done: false, current: true, date: nowIso, note: combinedNote || 'Additional details requested from citizen.' };
            return { ...t, done: false, current: false };
          }
          if (s === 'In Progress') {
            if (i < 3) return { ...t, done: true, current: false, date: t.date || nowIso, note: i === 2 ? `Reviewed and dispatched.${officerSuffix}` : t.note };
            if (i === 3) return { ...t, done: false, current: true, date: nowIso, note: combinedNote || `Work in progress.${officerSuffix}` };
            return { ...t, done: false, current: false };
          }
          if (s === 'Resolved') {
            return {
              ...t,
              done: true,
              current: false,
              date: t.date || nowIso,
              note: i === 4 ? (updated.resolutionNote || timelineNote || 'Resolved and closed.') : (i === 2 && updated.assignedOfficer ? `Assigned to ${updated.assignedOfficer}.` : t.note)
            };
          }
          return t;
        });
      }

      list[idx] = updated;
      this.saveComplaints(list);
      return updated;
    },

    submitRating(id, score, feedback) {
      const list = this.getComplaints();
      const idx = list.findIndex((c) => c.id === id);
      if (idx === -1) return null;

      const updated = {
        ...list[idx],
        rating: {
          score: Math.min(5, Math.max(1, Number(score) || 5)),
          feedback: String(feedback || '').trim(),
          submittedAt: new Date().toISOString()
        }
      };
      list[idx] = updated;
      this.saveComplaints(list);
      return updated;
    },

    getStats() {
      const list = this.getComplaints();
      const total = list.length;
      const breachedCount = list.filter((c) => getSlaInfo(c).key === 'breached').length;
      const atRiskCount = list.filter((c) => getSlaInfo(c).key === 'at-risk').length;
      const slaCompliance = total > 0 ? Math.round(((total - breachedCount) / total) * 100) : 100;

      const rated = list.filter((c) => c.rating && Number.isFinite(Number(c.rating.score)));
      const avgRating = rated.length > 0
        ? (rated.reduce((sum, c) => sum + Number(c.rating.score), 0) / rated.length).toFixed(1)
        : '—';

      return {
        total,
        pending: list.filter((c) => c.status === 'Pending' || c.status === 'Info Requested').length,
        inProgress: list.filter((c) => c.status === 'In Progress').length,
        resolved: list.filter((c) => c.status === 'Resolved').length,
        exactPending: list.filter((c) => c.status === 'Pending').length,
        infoRequested: list.filter((c) => c.status === 'Info Requested').length,
        breachedCount,
        atRiskCount,
        slaCompliance,
        avgRating,
        ratingCount: rated.length
      };
    },

    getSettings() {
      const defaults = {
        compactTable: false,
        showAiHints: true,
        rowsPerPage: 8
      };
      try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.SETTINGS) || '{}');
        return { ...defaults, ...saved };
      } catch {
        return defaults;
      }
    },

    saveSettings(settings) {
      localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(settings));
    },

    resetDemoData() {
      const seeded = buildSeedComplaints();
      localStorage.setItem(STORAGE_KEYS.COMPLAINTS, JSON.stringify(seeded));
      return seeded;
    }
  };

  /* ------------------------------------------------------------------------
     6. Shared UI Helpers
     ------------------------------------------------------------------------ */
  const CivicUI = {
    escapeHtml(value) {
      return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    },

    formatDate(iso, withTime = false) {
      if (!iso) return 'Pending';
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '—';
      const opts = { day: '2-digit', month: 'short', year: 'numeric' };
      if (withTime) {
        opts.hour = '2-digit';
        opts.minute = '2-digit';
      }
      return d.toLocaleDateString('en-IN', opts);
    },

    getStatusBadge(status) {
      const map = {
        'Pending': 'badge-pending',
        'In Progress': 'badge-progress',
        'Resolved': 'badge-resolved',
        'Info Requested': 'badge-info-req'
      };
      const cls = map[status] || 'badge-pending';
      return `<span class="badge ${cls}"><span class="badge-dot"></span>${this.escapeHtml(status)}</span>`;
    },

    getPriorityBadge(priority) {
      const map = {
        'Critical': 'badge-prio-critical',
        'High': 'badge-prio-high',
        'Medium': 'badge-prio-medium',
        'Low': 'badge-prio-low'
      };
      const cls = map[priority] || 'badge-prio-low';
      return `<span class="badge ${cls}">${this.escapeHtml(priority)}</span>`;
    },

    getSlaBadge(complaint) {
      const sla = getSlaInfo(complaint);
      const clsMap = {
        'breached': 'badge-sla-breached',
        'at-risk': 'badge-sla-at-risk',
        'on-track': 'badge-sla-on-track',
        'met': 'badge-sla-met'
      };
      const title = sla.detail ? ` title="${this.escapeHtml(sla.detail)}"` : '';
      return `<span class="badge ${clsMap[sla.key] || 'badge-sla-on-track'}"${title}>${this.escapeHtml(sla.label)}</span>`;
    },

    toast(message, type = 'info') {
      let container = document.getElementById('toastContainer');
      if (!container) {
        container = document.createElement('div');
        container.id = 'toastContainer';
        container.className = 'toast-container';
        container.setAttribute('role', 'status');
        container.setAttribute('aria-live', 'polite');
        document.body.appendChild(container);
      }

      const el = document.createElement('div');
      el.className = `toast ${type}`;
      el.innerHTML = `<span>${this.escapeHtml(message)}</span>`;
      container.appendChild(el);

      setTimeout(() => {
        el.style.opacity = '0';
        el.style.transform = 'translateX(14px)';
        el.style.transition = 'opacity 200ms ease, transform 200ms ease';
        setTimeout(() => el.remove(), 220);
      }, 3600);
    },

    openModal(modalId) {
      const backdrop = document.getElementById(modalId);
      if (!backdrop) return;
      backdrop.classList.add('open');
      backdrop.setAttribute('aria-hidden', 'false');
      document.body.style.overflow = 'hidden';
      const firstFocusable = backdrop.querySelector('button, [href], input, select, textarea');
      if (firstFocusable) firstFocusable.focus();
    },

    closeModal(modalId) {
      const backdrop = document.getElementById(modalId);
      if (!backdrop) return;
      backdrop.classList.remove('open');
      backdrop.setAttribute('aria-hidden', 'true');
      if (!document.querySelector('.modal-backdrop.open')) {
        document.body.style.overflow = '';
      }
    },

    initModals() {
      document.querySelectorAll('[data-close-modal]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.closeModal(btn.getAttribute('data-close-modal'));
        });
      });

      document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
        backdrop.addEventListener('click', (e) => {
          if (e.target === backdrop) this.closeModal(backdrop.id);
        });
      });

      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          document.querySelectorAll('.modal-backdrop.open').forEach((m) => this.closeModal(m.id));
          const drawer = document.getElementById('mobileDrawer');
          const menuBtn = document.getElementById('mobileMenuBtn');
          if (drawer && drawer.classList.contains('open')) {
            drawer.classList.remove('open');
            if (menuBtn) menuBtn.setAttribute('aria-expanded', 'false');
          }
        }
      });
    },

    initMobileNav() {
      const btn = document.getElementById('mobileMenuBtn');
      const drawer = document.getElementById('mobileDrawer');
      if (!btn || !drawer) return;

      btn.addEventListener('click', () => {
        const isOpen = drawer.classList.toggle('open');
        btn.setAttribute('aria-expanded', String(isOpen));
      });

      drawer.querySelectorAll('a').forEach((link) => {
        link.addEventListener('click', () => {
          drawer.classList.remove('open');
          btn.setAttribute('aria-expanded', 'false');
        });
      });
    },

    initInfoModals() {
      document.querySelectorAll('[data-info-modal]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const type = btn.getAttribute('data-info-modal');
          const titleEl = document.getElementById('infoModalTitle');
          const bodyEl = document.getElementById('infoModalBody');
          if (!titleEl || !bodyEl) return;

          const content = {
            privacy: {
              title: 'Privacy Notice',
              body: '<p>CivicPulse currently runs client-side in your browser. Complaint submissions, location coordinates, uploaded previews, ratings, and theme settings are stored locally via <code>localStorage</code> and are not transmitted to external municipal servers.</p>'
            },
            terms: {
              title: 'Terms & Data Disclaimer',
              body: '<p>Displayed civic records, AI triage insights, SLA metrics, and officer assignments represent simulated data for evaluation and demonstration. Do not submit real emergencies through this portal.</p>'
            },
            contact: {
              title: 'Municipal Contact Desk',
              body: '<p><strong>CivicPulse Operations Cell</strong></p><ul style="margin:0.65rem 0 0 1.2rem;color:var(--text-secondary);"><li>Email: support@civicpulse.gov</li><li>Civic Helpline: 1800-000-0000</li><li>Office: Smart City Command Centre, City Hall</li></ul>'
            }
          };

          const entry = content[type];
          if (!entry) return;
          titleEl.textContent = entry.title;
          bodyEl.innerHTML = entry.body;
          this.openModal('infoModal');
        });
      });
    },

    initFooterYear() {
      document.querySelectorAll('[data-current-year]').forEach((el) => {
        el.textContent = String(new Date().getFullYear());
      });
    }
  };

  /* ------------------------------------------------------------------------
     7. Live FastAPI Backend Client (Graceful Offline Fallback)
     ------------------------------------------------------------------------ */
  const API_BASE = window.location.protocol === 'file:' ? '' : '/api';

  const CivicAPI = {
    available: window.location.protocol !== 'file:',

    async request(path, options = {}) {
      if (!API_BASE) return null;
      try {
        const res = await fetch(`${API_BASE}${path}`, {
          headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
          ...options
        });
        if (!res.ok) return null;
        return await res.json();
      } catch {
        return null;
      }
    },

    health() {
      return this.request('/health');
    },

    listComplaints() {
      return this.request('/complaints');
    },

    getComplaint(id) {
      return this.request(`/complaints/${encodeURIComponent(id)}`);
    },

    findDuplicates(category, location) {
      const qs = new URLSearchParams({ category, location });
      return this.request(`/complaints/duplicates?${qs.toString()}`);
    },

    createComplaint(payload) {
      return this.request('/complaints', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
    },

    updateComplaint(id, payload) {
      return this.request(`/complaints/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(payload)
      });
    },

    upvote(id) {
      return this.request(`/complaints/${encodeURIComponent(id)}/upvote`, {
        method: 'POST'
      });
    },

    rate(id, score, feedback) {
      return this.request(`/complaints/${encodeURIComponent(id)}/rating`, {
        method: 'POST',
        body: JSON.stringify({ score, feedback })
      });
    },

    chat(message) {
      return this.request('/assistant/chat', {
        method: 'POST',
        body: JSON.stringify({ message })
      });
    },

    reset() {
      return this.request('/admin/reset', { method: 'POST' });
    }
  };

  // Async SQLite-backed methods attached to CivicStore (fall back locally if offline)
  CivicStore.sync = async function () {
    const data = await CivicAPI.listComplaints();
    if (data && Array.isArray(data.complaints)) {
      CivicStore.saveComplaints(data.complaints);
      window.dispatchEvent(new CustomEvent('civic:datasync', { detail: { source: 'sqlite', count: data.complaints.length } }));
      return data.complaints;
    }
    return CivicStore.getComplaints();
  };

  CivicStore.addComplaintAsync = async function (payload) {
    const created = await CivicAPI.createComplaint(payload);
    if (created && created.id) {
      const list = CivicStore.getComplaints().filter((c) => c.id !== created.id);
      list.unshift(created);
      CivicStore.saveComplaints(list);
      return created;
    }
    return CivicStore.addComplaint(payload);
  };

  CivicStore.findDuplicateAsync = async function (category, location) {
    const data = await CivicAPI.findDuplicates(category, location);
    if (data && Array.isArray(data.matches)) {
      return data.matches[0] || null;
    }
    return CivicStore.findDuplicate(category, location);
  };

  CivicStore.upvoteComplaintAsync = async function (id) {
    const res = await CivicAPI.upvote(id);
    if (res && res.complaint) {
      const list = CivicStore.getComplaints();
      const idx = list.findIndex((c) => c.id === res.complaint.id);
      if (idx !== -1) list[idx] = res.complaint;
      else list.unshift(res.complaint);
      CivicStore.saveComplaints(list);
      return res;
    }
    return CivicStore.upvoteComplaint(id);
  };

  CivicStore.updateComplaintAsync = async function (id, changes, timelineNote) {
    const res = await CivicAPI.updateComplaint(id, {
      status: changes.status,
      assignedOfficer: changes.assignedOfficer,
      resolutionNote: changes.resolutionNote,
      timelineNote,
      hitlRequired: changes.hitlRequired
    });
    if (res && res.id) {
      const list = CivicStore.getComplaints();
      const idx = list.findIndex((c) => c.id === res.id);
      if (idx !== -1) list[idx] = res;
      CivicStore.saveComplaints(list);
      return res;
    }
    return CivicStore.updateComplaint(id, changes, timelineNote);
  };

  CivicStore.submitRatingAsync = async function (id, score, feedback) {
    const res = await CivicAPI.rate(id, score, feedback);
    if (res && res.id) {
      const list = CivicStore.getComplaints();
      const idx = list.findIndex((c) => c.id === res.id);
      if (idx !== -1) list[idx] = res;
      CivicStore.saveComplaints(list);
      return res;
    }
    return CivicStore.submitRating(id, score, feedback);
  };

  CivicStore.resetDemoDataAsync = async function () {
    await CivicAPI.reset();
    return CivicStore.sync();
  };

  window.CivicAPI = CivicAPI;
  window.CivicTheme = CivicTheme;
  window.CivicStore = CivicStore;
  window.CivicUI = CivicUI;

  document.addEventListener('DOMContentLoaded', () => {
    CivicTheme.init();
    CivicUI.initMobileNav();
    CivicUI.initModals();
    CivicUI.initInfoModals();
    CivicUI.initFooterYear();
  });
})();
