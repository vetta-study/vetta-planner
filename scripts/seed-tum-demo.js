#!/usr/bin/env node
// seed-tum-demo.js — inject ~12 fake TUM students with plans, submissions, and
// events so the admin dashboard, review queue, coordinator workspace, and AI
// digest all render non-trivially during the board demo.
//
// Usage:  node scripts/seed-tum-demo.js
// Run after: node scripts/seed-tenant.js tum scripts/catalogues/tum.json
//
// Idempotent: deletes prior demo rows (identified by email @demo.tum.example)
// before re-inserting. Safe to re-run.

import { config } from "dotenv";

config({ path: ".env.new-neon.local" });
config({ path: ".env.local" });
config({ path: ".env" });

import { eq, sql } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import { PLAN_COLUMNS, TENANT_COLUMNS } from "../db/columns.js";

// ─── Helpers ─────────────────────────────────────────────────────────────────

function daysAgo(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d;
}

// ─── Course pools (real codes from scripts/catalogues/tum.json) ──────────────
// Each tuple: [courseCode, ec, assignedQ]

const COMMON_BASE = [
  ["THESIS", 30, 4], // thesis
  ["LRG0002", 11, 3], // forschungspraxis (Semesterarbeit)
  ["CLA20230", 2, 1], // schluesselkompetenzen
  ["LRG9903", 3, 1], // ergaenzungen
  ["LRG9904", 3, 2], // ergaenzungen
  ["LRG9905", 3, 3], // ergaenzungen
  ["ED010016", 4, 1], // hochschulpraktika
  ["MW0258", 4, 2], // hochschulpraktika (Aerodynamik Praktikum)
];
// EC sum = 30+11+2+3+3+3+4+4 = 60. Each student needs 60 more as mastermodule.

// 12 mastermodule courses × 5EC = 60EC → total 120EC (valid TUM plan)
const MM = {
  GESAMT: [
    ["ED110177", 5, 1],
    ["LRG0100", 5, 2],
    ["ED110168", 5, 1],
    ["MW2406", 5, 2],
    ["MW1397", 5, 1],
    ["ED140027", 5, 3],
    ["MW1420", 5, 1],
    ["ED110052", 5, 1],
    ["MW2123", 5, 2],
    ["ED110073", 5, 3],
    ["MW2463", 5, 3],
    ["MW1746", 5, 4],
  ],
  ANTRIEB: [
    ["EI70830", 5, 1],
    ["MW0510", 5, 1],
    ["MW0043", 5, 2],
    ["MW0066", 5, 1],
    ["ED110113", 5, 1],
    ["MW1420", 5, 1],
    ["MW2123", 5, 2],
    ["ED140027", 5, 3],
    ["MW0007", 5, 1],
    ["MW0833", 5, 2],
    ["MW2252", 5, 1],
    ["MW0612", 5, 1],
    // extras for at-risk overloaded student
    ["MW2476", 5, 3],
    ["MW1746", 5, 4],
  ],
  FLUID: [
    ["MW1692", 5, 1],
    ["MW0007", 5, 1],
    ["MW0877", 5, 2],
    ["MW2228", 5, 1],
    ["MW1628", 5, 2],
    ["ED140027", 5, 3],
    ["MW1420", 5, 1],
    ["MW2123", 5, 2],
    ["MW1393", 5, 1],
    ["MW0612", 5, 1],
    ["MW0838", 5, 2],
    ["MW2463", 5, 3],
  ],
  STRUKTUR: [
    ["MW1393", 5, 1],
    ["MW1394", 5, 1],
    ["MW0612", 5, 1],
    ["MW0063", 5, 2],
    ["ED160053", 5, 2],
    ["ED140027", 5, 3],
    ["MW1420", 5, 1],
    ["MW2123", 5, 2],
    ["MW0007", 5, 1],
    ["MW0838", 5, 2],
    ["MW2463", 5, 3],
    ["MW1746", 5, 4],
  ],
  DYNAMIK: [
    ["MW0838", 5, 2],
    ["MW0832", 5, 1],
    ["MW0833", 5, 2],
    ["MW2252", 5, 1],
    ["MW0837", 5, 1],
    ["ED110193", 5, 1],
    ["ED140027", 5, 3],
    ["MW1420", 5, 1],
    ["MW2123", 5, 2],
    ["MW0007", 5, 1],
    ["MW2463", 5, 3],
    ["MW1746", 5, 4],
  ],
  STUDSPEZ: [
    ["ED140027", 5, 3],
    ["MW1420", 5, 1],
    ["ED110052", 5, 1],
    ["MW2123", 5, 2],
    ["ED110073", 5, 3],
    ["EI70830", 5, 1],
    ["MW0510", 5, 1],
    ["MW0007", 5, 1],
    ["MW0832", 5, 1],
    ["MW1393", 5, 1],
    ["MW2463", 5, 3],
    ["MW0837", 5, 1],
  ],
};

// ─── Student definitions ──────────────────────────────────────────────────────
// mmCount: 12 → valid 120 EC | <12 → at-risk (EC < 120) | >12 → at-risk (EC > 120)
// submissionStatus: 'pending' | 'approved' | 'rejected'
// daysAgo: when submission was made; decisionDaysAgo: when advisor decided

const DEMO_STUDENTS = [
  {
    n: "01",
    name: "Anna Mueller",
    email: "a.mueller@demo.tum.example",
    track: "GESAMT",
    mmCount: 12,
    submissionStatus: "pending",
    daysAgo: 12,
    interests: "Sustainable aircraft design, hydrogen propulsion, electrification",
    ambitions: "Future aircraft architect at Airbus or DLR Germany",
    skills: "MATLAB, SolidWorks, basic CFD, fluid mechanics",
  },
  {
    n: "02",
    name: "Felix Braun",
    email: "f.braun@demo.tum.example",
    track: "ANTRIEB",
    mmCount: 12,
    submissionStatus: "pending",
    daysAgo: 10,
    interests: "Gas turbines, electric propulsion, rocket engines, combustion",
    ambitions: "Work at MTU Aero Engines on next-generation propulsion systems",
    skills: "Thermodynamics, combustion simulation, MATLAB, Python",
  },
  {
    n: "03",
    name: "Sophie Wagner",
    email: "s.wagner@demo.tum.example",
    track: "FLUID",
    mmCount: 6,
    submissionStatus: "pending",
    daysAgo: 8,
    atRisk: true,
    interests: "Computational aerodynamics, high-speed flows, wind tunnel testing",
    ambitions: "Research position in aerodynamics at TU Munich or Airbus",
    skills: "OpenFOAM, Python, fluid mechanics, experimental methods",
  },
  {
    n: "04",
    name: "Lukas Fischer",
    email: "l.fischer@demo.tum.example",
    track: "STRUKTUR",
    mmCount: 12,
    submissionStatus: "pending",
    daysAgo: 7,
    interests: "Composite materials, structural optimization, finite element analysis",
    ambitions: "Lightweight structures engineer at Airbus Hamburg or Premium AEROTEC",
    skills: "ANSYS, Python, materials science, NX",
  },
  {
    n: "05",
    name: "Emma Koch",
    email: "e.koch@demo.tum.example",
    track: "DYNAMIK",
    mmCount: 12,
    submissionStatus: "pending",
    daysAgo: 6,
    interests: "Flight control systems, UAV autonomy, spacecraft GNC",
    ambitions: "GNC engineer at OHB Systems, ESA, or Airbus Defence & Space",
    skills: "Simulink, MATLAB, control theory, Python, orbital mechanics",
  },
  {
    n: "06",
    name: "Maximilian Weber",
    email: "m.weber@demo.tum.example",
    track: "STUDSPEZ",
    mmCount: 12,
    submissionStatus: "pending",
    daysAgo: 5,
    interests: "Space systems, interdisciplinary engineering, orbital robotics",
    ambitions: "Systems engineer at ESA ESTEC or a New Space startup",
    skills: "Systems engineering, MBSE, Python, CAD, project management",
  },
  {
    n: "07",
    name: "Nina Schmidt",
    email: "n.schmidt@demo.tum.example",
    track: "GESAMT",
    mmCount: 12,
    submissionStatus: "pending",
    daysAgo: 4,
    interests: "Autonomous aircraft, eVTOL design, urban air mobility concepts",
    ambitions: "Product lead or technical PM at Lilium or Volocopter",
    skills: "MATLAB, systems design, aerodynamics, requirements engineering",
  },
  {
    n: "08",
    name: "Tom Bauer",
    email: "t.bauer@demo.tum.example",
    track: "ANTRIEB",
    mmCount: 14,
    submissionStatus: "pending",
    daysAgo: 3,
    atRisk: true,
    interests: "Hypersonic propulsion, advanced combustion, scramjets, ramjets",
    ambitions: "Research engineer at DLR Institute of Propulsion Technology",
    skills: "CFD, combustion chemistry, MATLAB, high-speed aerodynamics",
  },
  {
    n: "09",
    name: "Chiara Rossi",
    email: "c.rossi@demo.tum.example",
    track: "FLUID",
    mmCount: 12,
    submissionStatus: "approved",
    daysAgo: 25,
    decisionDaysAgo: 18,
    interests: "Helicopter aerodynamics, rotor CFD, offshore wind turbines",
    ambitions: "Aerodynamics specialist at Airbus Helicopters or Siemens Gamesa",
    skills: "Python, OpenFOAM, experimental aerodynamics, MATLAB",
    decisionNote: "Solid plan with good elective coverage across the FLUID pillar. Approved.",
  },
  {
    n: "10",
    name: "Patrick Hoffmann",
    email: "p.hoffmann@demo.tum.example",
    track: "STRUKTUR",
    mmCount: 12,
    submissionStatus: "approved",
    daysAgo: 22,
    decisionDaysAgo: 15,
    interests: "Fatigue analysis, additive manufacturing for aerospace, certification",
    ambitions: "Stress engineer at Premium AEROTEC, Boeing, or Airbus Toulouse",
    skills: "ANSYS, NX Nastran, composite layup, fatigue testing, Python",
    decisionNote: "Well-structured plan, strong FEM and composites focus. All category minimums met. Approved.",
  },
  {
    n: "11",
    name: "Hannah Klein",
    email: "h.klein@demo.tum.example",
    track: "DYNAMIK",
    mmCount: 12,
    submissionStatus: "approved",
    daysAgo: 20,
    decisionDaysAgo: 12,
    interests: "Nonlinear control, morphing aircraft, adaptive flight systems",
    ambitions: "Flight mechanics researcher at DLR Braunschweig or TUM Chair",
    skills: "MATLAB, Simulink, nonlinear optimization, Python",
    decisionNote: "Excellent selection of control and dynamics modules. Research internship well-placed. Approved.",
  },
  {
    n: "12",
    name: "Jonas Mueller",
    email: "j.mueller@demo.tum.example",
    track: "STUDSPEZ",
    mmCount: 5,
    submissionStatus: "rejected",
    daysAgo: 30,
    decisionDaysAgo: 20,
    atRisk: true,
    interests: "Still exploring — interested in space and control systems broadly",
    ambitions: "Undecided between industry and academia, need more guidance",
    skills: "Some MATLAB, learning Python, basic mechanics",
    decisionNote:
      "Plan falls significantly short of the 120 ECTS requirement (only ~85 ECTS planned). Missing Mastermodule coverage — please add electives from your focus pillar and resubmit.",
  },
];

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const db = getDb();

  // 1. Resolve TUM tenant
  const [tenant] = await db.select(TENANT_COLUMNS).from(schema.tenants).where(eq(schema.tenants.slug, "tum"));
  if (!tenant) {
    console.error("[seed-demo] TUM tenant not found — run seed-tenant.js tum first");
    process.exit(1);
  }
  console.log(`[seed-demo] tenant id=${tenant.id} name="${tenant.name}"`);

  // 2. Wipe prior demo data
  // Find existing demo users
  const existingDemoUsers = await db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(sql`${schema.users.email} LIKE '%@demo.tum.example'`);
  const demoUserIds = existingDemoUsers.map((u) => u.id);

  if (demoUserIds.length > 0) {
    // Events reference userId with ON DELETE SET NULL — delete events first
    await db.execute(
      sql`DELETE FROM events WHERE user_id = ANY(${sql.raw(`ARRAY[${demoUserIds.map((id) => `'${id}'::uuid`).join(",")}]`)})`
    );
    // Users cascade to memberships, plans, plan_courses, submissions, messages
    await db.execute(
      sql`DELETE FROM users WHERE id = ANY(${sql.raw(`ARRAY[${demoUserIds.map((id) => `'${id}'::uuid`).join(",")}]`)})`
    );
    console.log(`[seed-demo] wiped ${demoUserIds.length} prior demo users (+ cascaded rows)`);
  } else {
    console.log("[seed-demo] no prior demo data found — fresh insert");
  }

  // 3. Insert students
  for (const s of DEMO_STUDENTS) {
    const clerkId = `demo_tum_${s.n}`;

    // User
    const [user] = await db.insert(schema.users).values({ clerkId, email: s.email, name: s.name }).returning();

    // Membership (student)
    await db.insert(schema.memberships).values({
      userId: user.id,
      tenantId: tenant.id,
      role: "student",
    });

    // Plan
    const submittedAt = daysAgo(s.daysAgo);
    const [plan] = await db
      .insert(schema.plans)
      .values({
        userId: user.id,
        tenantId: tenant.id,
        trackCode: s.track,
        profileCode: null,
        name: `${s.name.split(" ")[0]}'s MSc Plan`,
        activeVariant: "A",
        interests: s.interests,
        ambitions: s.ambitions,
        skills: s.skills,
        state: {},
        createdAt: daysAgo(s.daysAgo + 5),
        updatedAt: submittedAt,
      })
      .returning(PLAN_COLUMNS);

    // Plan courses
    const pool = MM[s.track] || [];
    const mastermoduleCourses = pool.slice(0, s.mmCount);
    const allCourses = [...COMMON_BASE, ...mastermoduleCourses];

    const planCoursesRows = allCourses.map(([code, , q]) => ({
      planId: plan.id,
      courseCode: code,
      variant: "A",
      assignedQ: q,
      displayType: code === "THESIS" ? "core" : "elective",
    }));
    await db.insert(schema.planCourses).values(planCoursesRows);

    // Submission
    const submissionData = {
      planId: plan.id,
      userId: user.id,
      tenantId: tenant.id,
      trackCode: s.track,
      status: s.submissionStatus,
      comments: [],
      submittedAt,
    };
    if (s.submissionStatus !== "pending") {
      submissionData.decisionNote = s.decisionNote || null;
      submissionData.decidedAt = daysAgo(s.decisionDaysAgo);
    }
    const [submission] = await db.insert(schema.submissions).values(submissionData).returning();

    // Inbox message for decided submissions
    if (s.submissionStatus === "approved" || s.submissionStatus === "rejected") {
      const approved = s.submissionStatus === "approved";
      await db.insert(schema.messages).values({
        userId: user.id,
        tenantId: tenant.id,
        submissionId: submission.id,
        type: "decision",
        title: approved ? "Your plan has been approved" : "Your plan needs revision",
        body: s.decisionNote || (approved ? "Your plan has been approved." : "Please revise and resubmit."),
        readAt: approved ? daysAgo(s.decisionDaysAgo - 1) : null,
        createdAt: daysAgo(s.decisionDaysAgo),
      });
    }

    // Events for sparkline + funnel (spread across last 14 days)
    const eventDayOffset = Math.min(s.daysAgo, 13);
    await db.insert(schema.events).values([
      {
        tenantId: tenant.id,
        userId: user.id,
        type: "plan_created",
        payload: { track: s.track },
        createdAt: daysAgo(s.daysAgo + 4),
      },
      {
        tenantId: tenant.id,
        userId: user.id,
        type: "plan_validation",
        payload: {
          findingTypes: s.atRisk ? ["ec_out_of_range"] : [],
          prerequisiteConflicts: [],
          workloadIssues: [],
          resultedInShare: s.submissionStatus !== "rejected" ? "true" : "false",
        },
        createdAt: daysAgo(eventDayOffset),
      },
    ]);

    // Extra events for recently active students (creates sparkline variation)
    if (s.daysAgo <= 7) {
      await db.insert(schema.events).values({
        tenantId: tenant.id,
        userId: user.id,
        type: "plan_validation",
        payload: {
          findingTypes: [],
          prerequisiteConflicts: [],
          workloadIssues: [],
          resultedInShare: "true",
        },
        createdAt: daysAgo(Math.max(1, eventDayOffset - 2)),
      });
    }

    const ecTotal = COMMON_BASE.reduce((s, [, ec]) => s + ec, 0) + mastermoduleCourses.reduce((s, [, ec]) => s + ec, 0);
    console.log(`[seed-demo] student ${s.n} ${s.name} (${s.track}, ${ecTotal} EC, ${s.submissionStatus})`);
  }

  // 4. Verify
  const planCount = await db.execute(sql`SELECT COUNT(*)::int AS c FROM plans WHERE tenant_id = ${tenant.id}`);
  const subCount = await db.execute(
    sql`SELECT status, COUNT(*)::int AS c FROM submissions WHERE tenant_id = ${tenant.id} GROUP BY status ORDER BY status`
  );
  console.log(`\n[seed-demo] plans: ${planCount.rows[0]?.c}`);
  console.log("[seed-demo] submissions:", subCount.rows.map((r) => `${r.status}=${r.c}`).join(", "));
  console.log("[seed-demo] done — ready for demo");
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[seed-demo] error:", err);
    process.exit(1);
  });
