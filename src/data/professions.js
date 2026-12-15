// Aerospace engineering profession catalogue.
// Curated from LinkedIn job-post skill patterns and industry role descriptions.
// Used by: About You picker (frontend), professions DB table (seed), AI prompt enrichment.

export const PROFESSIONS = [
  {
    code: "STRESS",
    name: "Structural / Stress Engineer",
    category: "structures",
    family: "structures",
    desc: "Designs and certifies airframe, spacecraft, or launch-vehicle structures to meet static and fatigue strength requirements. Works with FEA tools to analyse stress fields, damage tolerance, and buckling in metallic and composite assemblies. Common employers: Airbus, Boeing, GKN Aerospace, DLR, ESA, SpaceX, Safran.",
    skills: ["FEA (Nastran/Abaqus/ANSYS)", "fatigue & damage tolerance", "composite structures", "Python/MATLAB", "CAD (CATIA/NX)", "structural analysis reports", "metallic design", "certification (EASA/FAA Part 25)", "Patran", "MSC Apex"],
  },
  {
    code: "AERO_CFD",
    name: "Aerodynamics / CFD Engineer",
    category: "aerodynamics",
    family: "aero_propulsion",
    desc: "Develops aerodynamic shapes and analyses flow fields around aircraft, spacecraft, or wind turbines using CFD simulations and wind-tunnel testing. Optimises lift, drag, stability, and control derivatives across the flight envelope. Common employers: Airbus, NLR, DLR, Dassault, Boom Supersonic, wind-energy OEMs.",
    skills: ["CFD (OpenFOAM/Fluent/SU2)", "Python/MATLAB", "mesh generation (Pointwise/ICEM)", "panel methods", "aerodynamic optimisation", "RANS/URANS modelling", "wind-tunnel testing", "DLM (aerodynamic loads)", "stability & control", "HPC computing"],
  },
  {
    code: "PROPULSION",
    name: "Propulsion / Gas Turbine Engineer",
    category: "propulsion",
    family: "aero_propulsion",
    desc: "Designs, analyses, and tests aircraft engines, rocket propulsion systems, or electric propulsion concepts. Covers turbomachinery aerodynamics, combustion, thermodynamic cycle analysis, and propulsion integration. Common employers: Rolls-Royce, Safran, GE Aerospace, Pratt & Whitney, Reaction Engines, ArianeGroup.",
    skills: ["gas turbine thermodynamics", "turbomachinery CFD", "combustion modelling", "MATLAB/Python", "rocket propulsion", "propulsion system integration", "NPSS/Gasturb", "compressor/turbine design", "electric propulsion", "noise & emissions"],
  },
  {
    code: "GNC",
    name: "Flight Dynamics & Control / GNC Engineer",
    category: "control",
    family: "space",
    desc: "Models aircraft or spacecraft dynamics and synthesises guidance, navigation, and control (GNC) laws to achieve stable, precise flight. Designs autopilots, attitude control systems, and re-entry guidance algorithms using model-based design and hardware-in-the-loop simulation. Common employers: ESA, Airbus DS, ISAE-SUPAERO, Thales Alenia Space, IngeniArs.",
    skills: ["control systems (state-space, LQR, H-inf)", "MATLAB/Simulink", "flight dynamics modelling", "Python", "model-based design", "sensor fusion", "Kalman filtering", "hardware-in-the-loop (HIL)", "DO-178/space ECSS standards", "astrodynamics (for spacecraft GNC)"],
  },
  {
    code: "SPACE_SYS",
    name: "Spacecraft / Satellite Systems Engineer",
    category: "space",
    family: "space",
    desc: "Defines satellite or spacecraft system architectures, manages subsystem budgets (mass, power, thermal, link), and integrates all subsystems from concept through operations. Interfaces between payload, platform, and launch-vehicle teams. Common employers: ESA, Airbus DS, Thales Alenia Space, OHB, SpaceX, Planet Labs, Eutelsat.",
    skills: ["systems engineering (MBSE)", "spacecraft subsystems (ADCS, power, thermal, RF)", "systems modelling (SysML/Capella)", "requirements management (DOORS)", "ECSS standards", "STK/GMAT", "Python", "risk & reliability analysis", "space mission analysis"],
  },
  {
    code: "SYSTEMS",
    name: "Aircraft Systems Engineer",
    category: "systems",
    family: "systems",
    desc: "Architects and integrates complex aircraft systems — hydraulics, avionics, electrical, fuel, ECS — ensuring interoperability and airworthiness. Leads requirements capture, trade-off analyses, and V&V activities across the programme. Common employers: Airbus, Boeing, Leonardo, Fokker, Collins Aerospace.",
    skills: ["systems engineering (SE process)", "requirements engineering (DOORS/Jama)", "MBSE (SysML)", "avionics architectures", "safety analysis (FHA/FMEA/FTA)", "ARP4754A", "ARINC 653/664", "Python/MATLAB", "integration & test", "configuration management"],
  },
  {
    code: "AIRCRAFT_DESIGN",
    name: "Aircraft / Vehicle Concept Design Engineer",
    category: "design",
    family: "systems",
    desc: "Performs multi-disciplinary design and optimisation (MDO) of novel aircraft or UAV concepts from early feasibility through preliminary design review. Trades propulsion, aerodynamics, structures, and operations to produce viable, optimised configurations. Common employers: Airbus X, Joby, Lilium, VoltAero, design consultancies, research institutes.",
    skills: ["MDO / design optimisation", "conceptual & preliminary design methods", "OpenVSP/SUMO", "aerodynamics", "weight estimation", "Python/MATLAB", "aircraft performance analysis", "propulsion integration", "cost modelling", "eVTOL design"],
  },
  {
    code: "AVIONICS",
    name: "Avionics / Embedded Systems Engineer",
    category: "avionics",
    family: "systems",
    desc: "Develops safety-critical avionics software and hardware for flight management, navigation, communications, and mission systems. Works to rigorous DO-178C/DO-254 standards in C/C++, Ada, or Rust, often in RTOS environments. Common employers: Thales, Collins Aerospace, Rockwell Collins, Safran Electronics, Diehl Aviation.",
    skills: ["embedded C/C++", "RTOS (VxWorks/FreeRTOS)", "DO-178C / DO-254", "ARINC 429/664", "FPGA (VHDL/Verilog)", "CAN/MIL-STD-1553", "safety analysis (FMEA)", "Python (test automation)", "Jenkins/CI", "model-based development"],
  },
  {
    code: "MATERIALS",
    name: "Materials & Composites Engineer",
    category: "materials",
    family: "structures",
    desc: "Develops and qualifies advanced structural materials — CFRP, GFRP, metal alloys, ceramic composites, additive-manufactured parts — for aerospace applications. Runs coupon testing, failure analysis, and process development for manufacturing and repair. Common employers: GKN Aerospace, Spirit AeroSystems, ONERA, DLR, Toray, research institutes.",
    skills: ["composite manufacturing (autoclave/OOA)", "laminate analysis (CLT)", "NDT/NDE inspection", "material testing & characterisation", "failure analysis", "CATIA V5", "finite element analysis", "material qualification (ASTM/EN)", "additive manufacturing", "Python (data analysis)"],
  },
  {
    code: "FLIGHT_TEST",
    name: "Flight Test Engineer",
    category: "flight_test",
    family: "test_ops",
    desc: "Plans, instructs, and analyses flight-test campaigns to verify aircraft performance, handling qualities, and systems functionality against certification requirements. Bridges between design, test operations, and airworthiness authorities. Common employers: Airbus, NLR, QinetiQ, DGA Essais en Vol, ETPS, Boeing Flight Test.",
    skills: ["flight-test techniques (NTPS/ETPS methods)", "aircraft performance analysis", "data acquisition (IADS/ACRA)", "stability & control derivatives", "MATLAB/Python", "EASA CS-25/FAR 25", "instrumentation & sensor systems", "test planning & reporting", "simulator validation", "safety of flight"],
  },
  {
    code: "THERMAL",
    name: "Thermal / Thermomechanical Engineer",
    category: "thermal",
    family: "structures",
    desc: "Designs thermal control systems for spacecraft, hypersonic vehicles, and aero-engine hot sections; performs thermal modelling and analysis to keep hardware within operating limits. Common employers: ESA, Thales Alenia Space, Airbus DS, DLR, NASA contractors, re-entry vehicle developers.",
    skills: ["thermal analysis (ESATAN/Thermal Desktop/Ansys Thermal)", "spacecraft thermal control", "heat transfer (conduction/convection/radiation)", "Python/MATLAB", "thermal protection systems", "ABAQUS thermo-structural coupling", "PCBs & electronics cooling", "cryogenics", "ECSS-E-ST-31"],
  },
  {
    code: "MANUFACTURING",
    name: "Manufacturing / Production Engineer",
    category: "manufacturing",
    family: "test_ops",
    desc: "Designs and optimises manufacturing processes for aerostructures, engines, or spacecraft — from lean-cell layout and tooling design to digital twin–driven quality control. Bridges design-for-manufacture constraints with production ramp-up. Common employers: Airbus, Fokker, Premium AEROTEC, Spirit AeroSystems, Safran, RUAG.",
    skills: ["lean manufacturing / Six Sigma", "CAD/CAM (CATIA/NX)", "NC programming", "composite manufacturing", "jigs & tooling design", "DFMA (design for manufacture & assembly)", "quality management (AS9100)", "process simulation (Delmia)", "MES/ERP systems", "Python (data/automation)"],
  },
  {
    code: "ASTRO",
    name: "Astrodynamics / Mission Analysis Engineer",
    category: "space",
    family: "space",
    desc: "Designs orbital trajectories, mission sequences, and launch windows for satellites, probes, and crewed missions. Uses numerical integrators and optimisation tools to balance Δv budget, transfer time, and operational constraints. Common employers: ESA, SpaceX, ArianeGroup, GMV, Airbus DS, research institutes.",
    skills: ["orbital mechanics", "trajectory optimisation (GPOPS/Dido/GMAT)", "STK (AGI)", "Python/MATLAB", "Keplerian & perturbed dynamics", "launcher performance", "SPICE toolkit", "ground station contact analysis", "interplanetary mission design", "Monte Carlo analysis"],
  },
  {
    code: "UAV",
    name: "UAV / Drone Systems Engineer",
    category: "uav",
    family: "systems",
    desc: "Designs, builds, and integrates unmanned air vehicles from concept to flight-test, covering airframe, propulsion, avionics, autopilot, and detect-and-avoid systems. Operates at the intersection of mechanical, electrical, and software engineering. Common employers: Shield AI, Joby, senseFly, Volocopter, Wingcopter, defence primes, start-ups.",
    skills: ["UAV airframe design", "flight controller (PX4/ArduPilot)", "ROS/ROS2", "Python/C++", "autopilot tuning (PID/adaptive control)", "RF & communication links", "GNSS/INS navigation", "computer vision / perception", "BVLOS regulations", "systems integration & test"],
  },
  {
    code: "AEROACOUSTICS",
    name: "Aeroacoustics Engineer",
    category: "aerodynamics",
    family: "aero_propulsion",
    desc: "Predicts and reduces aerodynamic noise from aircraft landing gear, high-lift devices, jet exhausts, rotors, and wind turbines. Combines analytical acoustic theory with CFD, CAA, and experimental acoustic measurement. Common employers: Airbus, NLR, DLR, NASA, wind-energy OEMs, acoustic consultancies.",
    skills: ["computational aeroacoustics (CAA)", "Lighthill's acoustic analogy", "CFD (LES/DES)", "wind-tunnel acoustic testing", "beamforming & microphone arrays", "Python/MATLAB", "OpenFOAM", "noise certification (ICAO Annex 16)", "rotor noise", "psychoacoustics basics"],
  },
  {
    code: "SAFETY",
    name: "Safety / Reliability / Certification Engineer",
    category: "systems",
    family: "systems",
    desc: "Leads airworthiness certification activities, functional hazard assessments, and reliability analyses to demonstrate safe design intent to regulators (EASA, FAA, ESA). Develops safety cases and manages compliance documentation throughout the product lifecycle. Common employers: Airbus, Boeing, Embraer, CAA/EASA, DNV, certification consultancies.",
    skills: ["safety analysis (FHA, FMEA, FTA, FMES)", "ARP4754A / ARP4761", "EASA CS-25 / DO-178C", "reliability engineering (Weibull)", "requirement verification & validation", "DOORS/Jama", "Python (fault-tree tools)", "risk management", "common cause analysis (ZSA/PRA)", "DO-160 environmental testing"],
  },
  {
    code: "LOADS_AEROELASTICITY",
    name: "Loads & Aeroelasticity Engineer",
    category: "structures",
    family: "structures",
    desc: "Computes aircraft structural loads envelopes (manoeuvre, gust, ground) and analyses static/dynamic aeroelastic phenomena such as flutter, divergence, and limit-cycle oscillations. Interfaces closely with aerodynamics, structures, and flight-testing teams. Common employers: Airbus, Boeing, NLR, DLR, ONERA.",
    skills: ["aeroelastic analysis (MSC Nastran SOL 145/146)", "DLM / strip theory", "flutter analysis", "dynamic structural analysis", "gust response analysis (EASA CS-25 App. G)", "Python/MATLAB", "ground vibration testing", "CFD-structural coupling", "flight loads monitoring", "Nastran/NASTRAN"],
  },
  {
    code: "WIND_ENERGY",
    name: "Wind Energy Engineer",
    category: "wind",
    family: "aero_propulsion",
    desc: "Designs and analyses wind turbine rotor blades, structural loads, aerodynamics, and offshore/onshore support structures. Works on energy yield assessment, turbine control systems, and grid integration across the full wind-farm lifecycle. Common employers: Vestas, Siemens Gamesa, Ørsted, DNV, ECN/TNO, offshore developers.",
    skills: ["BEM (blade element momentum theory)", "turbine loads (OpenFAST/Bladed)", "composite blade design", "wind resource assessment (WindPRO/WAsP)", "Python/MATLAB", "structural fatigue analysis", "CFD (wakes & turbulence)", "turbine control systems", "IEC 61400 standards", "GIS / site analysis"],
  },
  {
    code: "RD_SIM",
    name: "R&D / Simulation Engineer",
    category: "research",
    family: "test_ops",
    desc: "Conducts fundamental or applied research into new flight technologies — advanced propulsion concepts, novel materials, quantum navigation, or physics-based digital twins. Bridges academic research and industrial application. Common employers: DLR, NLR, ONERA, NASA, university research groups, tech-transfer spin-offs.",
    skills: ["Python / scientific Python stack (NumPy/SciPy/JAX)", "scientific programming (C++/Fortran)", "MATLAB/Simulink", "HPC & parallel computing", "data analysis & visualisation", "machine learning basics", "academic writing & publications", "experimental design & uncertainty quantification", "open-source contribution", "project proposal writing"],
  },
  {
    code: "OPS",
    name: "Flight / Mission Operations Engineer",
    category: "operations",
    family: "test_ops",
    desc: "Plans and manages flight operations, air traffic systems, or space mission control activities to ensure safe and efficient vehicle and network performance. Bridges engineering, logistics, and real-time decision-making across airlines, ATM agencies, and space operations centres. Common employers: KLM, Lufthansa, Eurocontrol, SESAR JU, ESA ESOC, EUMETSAT, DLR.",
    skills: ["flight operations & dispatch", "air traffic management (ATM/ATC systems)", "safety management systems (SMS)", "mission planning & scheduling", "Python (automation/data analysis)", "flight data monitoring (FDM/FOQA)", "performance monitoring & reporting", "ICAO/EASA operational regulations", "ground systems & MCC operations", "human factors & CRM"],
  },
  {
    code: "DATA_ML",
    name: "Data Science / ML Engineer (Aerospace)",
    category: "data",
    family: "test_ops",
    desc: "Applies machine learning, deep learning, and data analytics to aerospace problems: predictive maintenance, aircraft health monitoring, sensor fusion, trajectory prediction, and surrogate modelling for MDO. Common employers: Airbus AI centre, Rolls-Royce IntelligentEngine, Safran, NASA, airline MRO divisions, aerospace start-ups.",
    skills: ["Python (PyTorch/TensorFlow/scikit-learn)", "data engineering (Pandas/SQL)", "machine learning & deep learning", "surrogate modelling (GP/neural nets)", "computer vision (for inspection)", "MLOps (Docker/Kubernetes/MLflow)", "time-series analysis", "physics-informed neural networks", "data visualisation", "cloud computing (AWS/GCP/Azure)"],
  },
];

// The five families the About You picker groups the 21 roles into (W7).
// `category` above is NOT usable for this — it carries 17 values for 21 roles,
// most of them singletons, so grouping by it would produce a list of headings
// with one card under each. `family` is a second, coarser axis added purely
// for the picker; nothing server-side reads it (scripts/seed-tudelft.js only
// persists code/name/category/desc/skills).
// Order here is the render order. `label` is the English source string; the
// matching German lives in src/i18n/de.js and is resolved at render time.
export const PROFESSION_FAMILIES = [
  { key: "structures", label: "Structures & materials" },
  { key: "aero_propulsion", label: "Aerodynamics & propulsion" },
  { key: "space", label: "Space & flight dynamics" },
  { key: "systems", label: "Systems, avionics & safety" },
  { key: "test_ops", label: "Test, operations & data" },
];

// Preselected career target per TU Delft track (+ profile where the profile
// genuinely narrows the role). No track→profession relationship existed
// anywhere in the codebase before this — not in tracks.js, not in the AI
// context assembly — so this map is explicit and hand-authored rather than
// derived. Keys are TRACKS codes from ./tracks.js; profile keys are that
// track's `profiles` keys.
//
// Tenants whose track codes are not listed here (TUM pillars, any future
// tenant) get NO preselection — defaultProfessionFor returns "" and the
// picker opens empty, exactly as it did before.
const DEFAULT_PROFESSION_BY_TRACK = {
  // Aerospace Structures & Materials
  ASM: { _: "STRESS", MM: "MATERIALS", DSS: "STRESS", SFS: "STRESS" },
  // Aerodynamics & Wind Energy
  AWE: { _: "AERO_CFD", AERO: "AERO_CFD", WE: "WIND_ENERGY" },
  // Control & Operations
  CO: { _: "GNC", CS: "GNC", OE: "OPS" },
  // Flight Performance & Propulsion
  FPP: { _: "PROPULSION", AD: "AIRCRAFT_DESIGN", PS: "PROPULSION" },
  // Space
  SP: { _: "SPACE_SYS", SE: "SPACE_SYS", SF: "ASTRO", PE: "ASTRO" },
};

/**
 * Default profession code for a track (+ optional profile), or "" when the
 * track is unknown to the map above.
 * @param {string} [trackCode]
 * @param {string} [profileCode]
 * @returns {string}
 */
export function defaultProfessionFor(trackCode, profileCode) {
  const entry = DEFAULT_PROFESSION_BY_TRACK[trackCode];
  if (!entry) return "";
  return entry[profileCode] || entry._ || "";
}
