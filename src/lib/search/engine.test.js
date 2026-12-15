import { beforeAll, describe, expect, it } from "vitest";
import { getIndex } from "./engine.js";

// Forty real catalogue rows, not invented ones: twenty from
// scripts/catalogues/tum.json (German i18n blocks, long descriptions, two rows
// that carry no prose at all) and twenty from src/data/courses.js (no i18n,
// short descriptions, the many-small-tags convention). Every field is verbatim
// except that long prose values are cut at a word boundary near 200 characters
// so this file stays readable — a truncated real description, never a rewritten
// one. Two rows keep a contiguous excerpt from further inside the text rather
// than its opening, because the phrase under test lives there: MW2221's
// "unmanned aerial vehicles" and MW1393's "Laminattheorie".
//
// Held as JSON inside String.raw so the data reads as data and the JSON's own
// \" escapes survive the template literal intact.
const CATALOGUE = JSON.parse(String.raw`[
  {"code":"MW0007","name":"Aerodynamics of Aircraft 1","ec":5,"quarters":[1,3],"span":1,"type":"elective","tracks":["FLUID"],"tags":["core-module","aerodynamics","aerospace"],"prereqs":[],"category":"mastermodule","desc":"(1) Basic principles and fundamental terms, (2) mission and flight mechanical aspects, (3) Potential flow, (4) Integral equation for two-dimensional lifting surfaces, (5) Theory of airfoils and","assessment":"The examination consists of a two-part written exam (90 min). By means of this exam the candidate needs to show, that he/she is able to recognize a problem and to find a way to solve the problem.","expectedKnowledge":"Fluid Mechanics I","i18n":{"de":{"name":"Flugzeugaerodynamik 1","desc":"(1) Grundprinzipien und grundlegende Begriffe, (2) Missions- und flugmechanische Aspekte, (3) Potentialströmung, (4) Integralgleichung für zweidimensionale tragende Flächen, (5) Profiltheorie und","assessment":"Die Prüfung besteht aus einer zweiteiligen schriftlichen Klausur (90 min). Mittels dieser Prüfung muss der/die Kandidat/in zeigen, dass er/sie in der Lage ist, ein Problem zu erkennen und einen","expectedKnowledge":"Fluidmechanik I"}}},
  {"code":"MW0877","name":"Aerodynamics of Aircraft 2","ec":5,"quarters":[2,4],"span":1,"type":"elective","tracks":["FLUID"],"tags":["core-module","aerodynamics","aerospace"],"prereqs":["MW0007"],"category":"mastermodule","desc":"The module Aerodynamics of Aircraft II extends the basics imparted by the module Aerodynamics of Aircraft I about the basics of calculation and the analysis of air forces acting on aircraft.","assessment":"The examination consists of a two-part written exam. By means of this exam the candidate needs to show, that he/she is able to recognize a problem and to find a way to solve the problem. The exam","expectedKnowledge":"Fluid Mechanics I, Fluid Mechanics II, Aerodynamics of Aircraft I","i18n":{"de":{"name":"Aerodynamik von Flugzeugen II","desc":"Das Modul Aerodynamik von Flugzeugen II erweitert die Grundlagen, die durch das Modul Aerodynamik von Flugzeugen I vermittelt wurden, über die Grundlagen der Berechnung und Analyse von Luftkräften,","assessment":"Die Prüfung besteht aus einer zweiteiligen schriftlichen Klausur. Mithilfe dieser Klausur muss der/die Kandidat/in zeigen, dass er/sie in der Lage ist, ein Problem zu erkennen und einen Lösungsweg","expectedKnowledge":"Strömungsmechanik I, Strömungsmechanik II, Aerodynamik von Flugzeugen I"}}},
  {"code":"MW1393","name":"Analysis and Design of Composite Structures","ec":5,"quarters":[1,3],"span":1,"type":"elective","tracks":["STRUKTUR"],"tags":["core-module","structures","aerospace"],"prereqs":[],"category":"mastermodule","desc":"Introduction/Motivation (Overview of component design and development using a demonstrator component); Classical Laminate Theory and First Ply Failure criteria; Design philosophy (safety concept,","assessment":"In a written examination (2 parts of 45 min each = 90 min), the taught content must be applied to various tasks. In the theory part (Part 1), the understanding of the theoretical foundations is","expectedKnowledge":"Fiber, matrix, and composite materials with their properties; Manufacturing processes for composite components","i18n":{"de":{"name":"Analyse und Auslegung von Faserverbundstrukturen","desc":"Einführung/Motivation (Überblick über die Bauteilauslegung und -entwicklung am Beispiel eines Demonstratorbauteils); Klassische Laminattheorie und Kriterien für das erste Faserbruchversagen (First","assessment":"In einer schriftlichen Prüfung (2 Teile à 45 min = 90 min) sind die vermittelten Inhalte auf verschiedene Aufgabenstellungen anzuwenden. Im Theorieteil (Teil 1) wird das Verständnis der theoretischen","expectedKnowledge":"Faser-, Matrix- und Verbundwerkstoffe mit ihren Eigenschaften; Fertigungsverfahren für Faserverbundbauteile"}}},
  {"code":"MW1628","name":"Applied CFD","ec":5,"quarters":[2,4],"span":1,"type":"elective","tracks":["FLUID"],"tags":["core-module","aerodynamics","aerospace"],"prereqs":["MW0595"],"category":"mastermodule","desc":"The module Applied CFD offers an introduction to numerical fluid mechanics. The lecture covers (1) the basics of mathematical, physical and numerical modeling of turbulent flows, (2) methods for the","assessment":"The final grade consists of a project work (CFD simulation - 40% of the grade) and a written exam (60% of the grade). In the 45-minute written test, students should demonstrate that they understand","expectedKnowledge":"Fluid mechanics I, Fluid mechanics II, Fundamentals of numerical fluid mechanics, Previous or parallel completion of the module \"turbulent flows\" is advantageous.","i18n":{"de":{"name":"Angewandte CFD","desc":"Das Modul Angewandte CFD bietet eine Einführung in die numerische Strömungsmechanik. Die Vorlesung behandelt (1) die Grundlagen der mathematischen, physikalischen und numerischen Modellierung","assessment":"Die Gesamtnote setzt sich zusammen aus einer Projektarbeit (CFD-Simulation – 40 % der Note) und einer schriftlichen Prüfung (60 % der Note). In der 45-minütigen schriftlichen Prüfung sollen die","expectedKnowledge":"Strömungsmechanik I, Strömungsmechanik II, Grundlagen der numerischen Strömungsmechanik, Früherer oder paralleler Abschluss des Moduls „Turbulente Strömungen“ ist von Vorteil."}}},
  {"code":"MW1846","name":"Computational Fluid Dynamics - Practical Course","ec":4,"quarters":[1,2,3,4],"span":1,"type":"elective","tracks":[],"tags":["lab-course"],"prereqs":["MW0595","MW1628"],"category":"hochschulpraktika","desc":"Introduction to the use of the commercial software ANSYS-CFX for flow simulation by means of solving fluid-mechanical problems (flow around a 2D airfoil, channel inlet, convergent-divergent nozzle","assessment":"Continuous assessment character; assessment of results from assigned tasks using prepared forms; short presentation.","expectedKnowledge":"Fluid Mechanics I, Fluid Mechanics II, Applied CFD, Fundamentals of Numerical Fluid Mechanics, Turbulent Flows, Gas Dynamics","i18n":{"de":{"name":"Numerische Strömungsmechanik - Praktikum","desc":"Einführung in die Anwendung der kommerziellen Software ANSYS-CFX zur Strömungssimulation mittels der Lösung strömungsmechanischer Probleme (Umströmung eines 2D-Flügelprofils, Kanaleinlauf,","assessment":"Begleitender Leistungsnachweis; Bewertung der Ergebnisse aus zugewiesenen Aufgaben mittels vorbereiteter Formulare; Kurzpräsentation.","expectedKnowledge":"Strömungsmechanik I, Strömungsmechanik II, Angewandte Numerische Strömungsmechanik, Grundlagen der Numerischen Strömungsmechanik, Turbulente Strömungen, Gasdynamik"}}},
  {"code":"MW0265","name":"CAD in Aircraft Design CATIA V5","ec":4,"quarters":[1,2,3,4],"span":1,"type":"elective","tracks":[],"tags":["lab-course"],"prereqs":[],"category":"hochschulpraktika","desc":"Introduction to the world of CAD and the program structure of CATIA V5 Part Design (2D Sketch Creation, 3D Part Design) Generative Shape Design (Freeform Surface Design) Assembly Design (Assembly of","assessment":"In a written examination (65% of the overall grade), the taught content will be assessed in the form of a multi-part computer-aided design task and written short questions. All aids are permitted","expectedKnowledge":"Flugzeugentwurf (empfohlen)","i18n":{"de":{"name":"CAD im Flugzeugentwurf CATIA V5","desc":"Einführung in die Welt des CAD und die Programmstruktur von CATIA V5: Part Design (2D-Skizzenerstellung, 3D-Bauteilkonstruktion) Generative Shape Design (Freiformflächenkonstruktion) Assembly Design","assessment":"In einer schriftlichen Prüfung (65 % der Gesamtnote) werden die vermittelten Inhalte in Form einer mehrteiligen rechnergestützten Konstruktionsaufgabe und schriftlichen Kurzfragen bewertet. Im","expectedKnowledge":"Flugzeugentwurf (empfohlen)"}}},
  {"code":"LRG2200","name":"Design of Unmanned Aerial Systems","ec":3,"quarters":[1,3],"span":1,"type":"elective","tracks":[],"tags":["supplementary"],"prereqs":["LRG0100"],"category":"ergaenzungen","desc":"The module covers the following topics: - Introduction to UAVs: terminology, historical development, and classification schemes - Overview of relevant civil and military regulations, such as EASA","assessment":"The module examination is conducted in the form of a written exam with a duration of 60 minutes. The only permitted aids are a non-programmable calculator and a ruler. By answering short questions,","expectedKnowledge":"Lecture Aircraft Design Basics successfully completed.","i18n":{"de":{"name":"Entwurf Unbemannter Flugsysteme","desc":"Das Modul behandelt die folgenden Themen: - Einführung in UAVs: Terminologie, historische Entwicklung und Klassifizierungsschemata - Überblick über relevante zivile und militärische Vorschriften, wie","assessment":"Die Modulprüfung erfolgt in Form einer schriftlichen Klausur mit einer Dauer von 60 Minuten. Als einzige zugelassene Hilfsmittel sind ein nicht programmierbarer Taschenrechner und ein Lineal erlaubt.","expectedKnowledge":"Die Vorlesung Grundlagen des Flugzeugentwurfs wurde erfolgreich abgeschlossen."}}},
  {"code":"MW2221","name":"Fundamentals of Aircraft Operations","ec":3,"quarters":[1,3],"span":1,"type":"elective","tracks":[],"tags":["supplementary"],"prereqs":[],"category":"ergaenzungen","desc":"aircraft operation, environmental impact of aviation, electric aircraft, unmanned aerial vehicles (military aircraft operation, aircraft maintenance). At the end of the course, students are able to","assessment":"The examination of this course is conducted in written form. This is to verify that students are able to understand problems in the field of the course contents without using any aid (exception:","expectedKnowledge":"Fundamentals of Aeronautical Engineering (recommended), Aircraft Design (recommended).","i18n":{"de":{"name":"Grundlagen des Flugbetriebs","desc":"Die Lehrveranstaltung „Grundlagen des Flugbetriebs“ behandelt ein multidisziplinäres Spektrum relevanter Themen im Bereich des Flugbetriebs mit Fokus auf den kommerziellen Lufttransport. Beginnend","assessment":"Die Prüfung dieser Lehrveranstaltung erfolgt in schriftlicher Form. Damit soll überprüft werden, dass die Studierenden in der Lage sind, Probleme im Bereich der Lehrveranstaltungsinhalte ohne","expectedKnowledge":"Grundlagen der Luftfahrttechnik (empfohlen), Flugzeugentwurf (empfohlen)."}}},
  {"code":"ED110100","name":"UAV Operations Lab","ec":4,"quarters":[1,2,3,4],"span":1,"type":"elective","tracks":[],"tags":["lab-course"],"prereqs":[],"category":"hochschulpraktika","desc":"The content taught in the module consist of the following: • Differences to manned aviation • Aviation safety • Air law • Specific Operations Risk Assessment • Meteorology • Human performance •","assessment":"The graded examination consists of a theoretical part (written examination; approx. 60 minutes) and a practical part (approx. 30 minutes). The theoretical part counts for 70% and the practical part","expectedKnowledge":"Bachelor in the elective area from the 5th semester","i18n":{"de":{"name":"Labor für UAV-Betrieb","desc":"Die in diesem Modul vermittelten Inhalte umfassen Folgendes: • Unterschiede zur bemannten Luftfahrt • Flugsicherheit • Luftrecht • Spezifische Betriebsrisikobewertung (Specific Operations Risk","assessment":"Die benotete Prüfung besteht aus einem theoretischen Teil (schriftliche Prüfung; ca. 60 Minuten) und einem praktischen Teil (ca. 30 Minuten). Der theoretische Teil zählt 70% und der praktische Teil","expectedKnowledge":"Bachelor im Wahlbereich ab dem 5. Semester"}}},
  {"code":"LRG0100","name":"Aircraft Design Basics","ec":5,"quarters":[2,4],"span":1,"type":"elective","tracks":["GESAMT"],"tags":["core-module","systems","aerospace"],"prereqs":["MW0063"],"category":"mastermodule","desc":"1. Introduction Historic evolution Design process 2. Aerodynamics Lift Drag Airfoil design High-lift devices Drag reduction Stability and trim 3. Structure and mass Main assemblies Mass estimation","assessment":"The module exam is conducted in the form of a written examination (90 min). Allowed aids are a non-programmable calculator and a ruler. Based on short questions and calculation tasks, the students","expectedKnowledge":"Basic Mathematics, Differential and Integral Calculus, CAD/TD for Aerospace Engineers, Aerospace Structures and Elements","i18n":{"de":{"name":"Grundlagen des Flugzeugentwurfs","desc":"1. Einführung Historische Entwicklung Entwurfsprozess 2. Aerodynamik Auftrieb Widerstand Tragflächenprofilentwurf Hochauftriebshilfen Widerstandsreduzierung Stabilität und Trimmung 3. Struktur und","assessment":"Die Modulprüfung wird in Form einer schriftlichen Prüfung (90 min) durchgeführt. Zugelassene Hilfsmittel sind ein nicht-programmierbarer Taschenrechner und ein Lineal. Anhand von Kurzfragen und","expectedKnowledge":"Grundlagen der Mathematik, Differential- und Integralrechnung, CAD/TD für Luft- und Raumfahrtingenieure, Luft- und Raumfahrtstrukturen und -elemente"}}},
  {"code":"MW2228","name":"Aeroelasticity","ec":5,"quarters":[1,2,3,4],"span":1,"type":"elective","tracks":["FLUID"],"tags":["core-module","aerodynamics","aerospace"],"prereqs":["ED160054","ED160053","MW1995","MW2098"],"category":"mastermodule","desc":"The course describes basic aeroelastic phenomena arising from the mutual interaction of elastic, aerodynamic and inertial forces on a structure, with special emphasis on problems related to fixed","assessment":"Students will be evaluated based on the final examination.","expectedKnowledge":"Mechanics and aerodynamics.","i18n":{"de":{"name":"Aeroelastizität","desc":"Der Kurs beschreibt grundlegende aeroelastische Phänomene, die aus der gegenseitigen Wechselwirkung von elastischen, aerodynamischen und Trägheitskräften an einer Struktur entstehen, mit besonderem","assessment":"Die Studierenden werden auf der Grundlage der Abschlussprüfung bewertet.","expectedKnowledge":"Mechanik und Aerodynamik."}}},
  {"code":"MW0798","name":"Boundary-Layer Theory","ec":5,"quarters":[1,2,3,4],"span":1,"type":"elective","tracks":["FLUID"],"tags":["core-module","aerodynamics","aerospace"],"prereqs":["MW0006"],"category":"mastermodule","desc":"Based on the existing knowledge of Fluidmechanics I/II the general context of Navier-Stokes equations is repeated and their analytical solution are discussed. Furthermore, the following topics from","assessment":"The exam will be held in a written format (overall duration 90 minutes). The exam content covers the entire lecture content. Facts- and context based knowledge is shown in a question/short answer","expectedKnowledge":"Fluidmechanics I, Fluidmechanics II, Thermodynamics, eventually heat- and mass transfer would be beneficial but is not mandatory.","i18n":{"de":{"name":"Grenzschichttheorie","desc":"Basierend auf den vorhandenen Kenntnissen aus Fluidmechanik I/II werden die allgemeinen Zusammenhänge der Navier-Stokes-Gleichungen wiederholt und deren analytische Lösungen diskutiert. Des Weiteren","assessment":"Die Prüfung wird schriftlich abgehalten (Gesamtdauer 90 Minuten). Der Prüfungsinhalt umfasst den gesamten Vorlesungsstoff. Fakten- und kontextbasiertes Wissen wird in einem Frage-/Kurzantwortteil von","expectedKnowledge":"Fluidmechanik I, Fluidmechanik II, Thermodynamik, gegebenenfalls wäre Wärme- und Stoffübertragung von Vorteil, ist aber nicht zwingend erforderlich."}}},
  {"code":"MW0595","name":"Turbulent Flows","ec":5,"quarters":[2,4],"span":1,"type":"elective","tracks":["FLUID"],"tags":["core-module","aerodynamics","aerospace"],"prereqs":[],"category":"mastermodule","desc":"Phenomenology of turbulent flows, physics of turbulent flows: governing equations, transition, statistical description, canonical flows, numerical simulation of turbulent flows, turbulence modelling,","assessment":"The exam of this course is in written form. Students shall demonstrate the ability to identify a problem and formulate the proper solution path with limited time (90 min) and limited auxiliary means.","expectedKnowledge":"Fluidmechanics I, Fluidmechanics II","i18n":{"de":{"name":"Turbulente Strömungen","desc":"Phänomenologie turbulenter Strömungen, Physik turbulenter Strömungen: Grundgleichungen, Transition, statistische Beschreibung, kanonische Strömungen, numerische Simulation turbulenter Strömungen,","assessment":"Die Prüfung dieses Kurses erfolgt in schriftlicher Form. Die Studierenden sollen die Fähigkeit demonstrieren, ein Problem zu identifizieren und den richtigen Lösungsweg mit begrenzter Zeit (90 min)","expectedKnowledge":"Strömungsmechanik I, Strömungsmechanik II"}}},
  {"code":"MW0832","name":"Aircraft Performance","ec":5,"quarters":[1,3],"span":1,"type":"elective","tracks":["DYNAMIK"],"tags":["core-module","dynamics-control","aerospace"],"prereqs":[],"category":"mastermodule","desc":"The lecture Flight System Dynamics I provides an insight into aircraft performance calculation and explains the flight dynamics based on analytical approximations for aerodynamical, propulsive and","assessment":"The exam takes place in the form of a written test (90 min). This test consists of two parts, which are taken consecutively: Part 1: Short questions (45 min) + Part 2: Calculation tasks (45 min)","i18n":{"de":{"name":"Flugleistung","desc":"Die Vorlesung Flugsystemdynamik I gibt einen Einblick in die Flugleistungsberechnung von Flugzeugen und erklärt die Flugdynamik basierend auf analytischen Approximationen für aerodynamische,","assessment":"Die Prüfung findet in Form einer schriftlichen Klausur (90 Min.) statt. Diese Klausur besteht aus zwei Teilen, die nacheinander bearbeitet werden: Teil 1: Kurze Fragen (45 Min.) + Teil 2:"}}},
  {"code":"MW0357","name":"Gas Dynamics","ec":5,"quarters":[2,4],"span":1,"type":"elective","tracks":["FLUID"],"tags":["core-module","aerodynamics","aerospace"],"prereqs":["MW1628"],"category":"mastermodule","desc":"Based on the pre-knowledge of Fluidmechanics I the compressible Navier-Stokes equations and the main theorems of thermodynamics are introductorily repeated. Bottom-up on this, the stationary theory","assessment":"The exam (written exam, 90 min) consists of extended short questions that cover the entire range of topics discussed in the lectures. In the exam no aids are allowed - except for writing / drawing","expectedKnowledge":"Necessary are the basic study courses Fluidmechanics I and Thermodynamics, recommended but in no case obligatory are the courses Fluidmechanics II, Thermodynamics II, Applied CFD also courses in the","i18n":{"de":{"name":"Gasdynamik","desc":"Aufbauend auf den Vorkenntnissen aus Strömungsmechanik I werden die kompressiblen Navier-Stokes-Gleichungen und die Hauptsätze der Thermodynamik einleitend wiederholt. Darauf aufbauend werden die","assessment":"Die Prüfung (schriftliche Klausur, 90 Min.) besteht aus erweiterten Kurzfragen, die den gesamten in den Vorlesungen behandelten Themenbereich abdecken. In der Prüfung sind keine Hilfsmittel erlaubt –","expectedKnowledge":"Notwendig sind die grundlegenden Lehrveranstaltungen Strömungsmechanik I und Thermodynamik. Empfohlen, aber keinesfalls verpflichtend, sind die Lehrveranstaltungen Strömungsmechanik II, Thermodynamik"}}},
  {"code":"MW1692","name":"Aeroacoustics","ec":5,"quarters":[1,3],"span":1,"type":"elective","tracks":["FLUID"],"tags":["core-module","aerodynamics","aerospace"],"prereqs":[],"category":"mastermodule","desc":"Properties of sound and its quantitative description; wave equation of linear acoustics, planar waves, impedance, reflection, transmission propagation of sound in ducts, modal structure;","assessment":"The learning outcomes are verified in a 90-minute written examination. Students demonstrate their knowledge of fundamental facts about aeroacoustics and their understanding of the related","expectedKnowledge":"Fluid mechanics I, Fluid mechanics II","i18n":{"de":{"name":"Aeroakustik","desc":"Eigenschaften des Schalls und dessen quantitative Beschreibung; Wellengleichung der linearen Akustik, ebene Wellen, Impedanz, Reflexion, Transmission, Schallausbreitung in Kanälen, Modenstruktur;","assessment":"Die Lernergebnisse werden in einer 90-minütigen schriftlichen Prüfung überprüft. Die Studierenden zeigen ihr Wissen über grundlegende Fakten der Aeroakustik und ihr Verständnis der damit verbundenen","expectedKnowledge":"Strömungsmechanik I, Strömungsmechanik II"}}},
  {"code":"ED110169","name":"Design / Build / Fly","ec":4,"quarters":[1,3],"span":1,"type":"elective","tracks":[],"tags":["lab-course"],"prereqs":[],"category":"hochschulpraktika","desc":"To kick off the course, a short exercise will guide each student in using simple historical and zero-order methods to create a first shot sized aircraft design of his/her own. The rest of the","assessment":"The participants will be assessed on their contribution and quality of the following parts: - Individual preparation and presentation of an aircraft concept - Small team work to improve the aircraft","expectedKnowledge":"At least one of the following lectures: Aircraft design, Aircraft design basics, Fundamentals of Aeronautical Engineering, Introduction to Flight Mechanics and Control, FSD I, Fundamentals of FSD,","i18n":{"de":{"name":"Entwerfen / Bauen / Fliegen","desc":"Zu Beginn des Kurses wird eine kurze Übung jeden Studierenden dabei anleiten, mithilfe einfacher historischer Methoden und Methoden nullter Ordnung einen ersten, grob dimensionierten Flugzeugentwurf","assessment":"Die Teilnehmenden werden anhand ihres Beitrags und der Qualität der folgenden Bestandteile bewertet: - Individuelle Vorbereitung und Präsentation eines Flugzeugkonzepts - Kleine Teamarbeit zur","expectedKnowledge":"Mindestens eine der folgenden Vorlesungen: Flugzeugentwurf, Grundlagen des Flugzeugentwurfs, Grundlagen der Luftfahrttechnik, Einführung in die Flugmechanik und Regelung, FSD I, Grundlagen der"}}},
  {"code":"THESIS","name":"Master's Thesis","ec":30,"quarters":[1,2,3,4],"span":1,"type":"core","tracks":["GESAMT","ANTRIEB","FLUID","STRUKTUR","DYNAMIK","STUDSPEZ"],"tags":["thesis","aerospace"],"prereqs":[],"category":"thesis","i18n":{"de":{"name":"Masterarbeit"}}},
  {"code":"ED110229","name":"Lunar Science and Exploration","ec":5,"quarters":[1,2,3,4],"span":1,"type":"elective","tracks":["STUDSPEZ"],"tags":["core-module","programme-specific","aerospace"],"prereqs":[],"category":"mastermodule","i18n":{"de":{"name":"Mondwissenschaft und Erkundung"}}},
  {"code":"MW2123","name":"Aerodynamic Design of Turbomachinery","ec":5,"quarters":[2,4],"span":1,"type":"elective","tracks":["STUDSPEZ"],"tags":["core-module","programme-specific","aerospace"],"prereqs":[],"category":"mastermodule","desc":"Compressor and turbine architecture and designs, turbomachinery areas of application, operating principles of turbomachines, fundamentals of fluid- and thermodynamics, conservation equations in","assessment":"The examination is carried out as a written exam, within a time limitation of 90 minutes. A questionaire-style section addresses the ability of student to understand and apply the fundamentals of","expectedKnowledge":"Flight Propulsion and Gas Turbines","i18n":{"de":{"name":"Aerodynamische Auslegung von Turbomaschinen","desc":"Architektur und Auslegungen von Verdichtern und Turbinen, Anwendungsbereiche von Turbomaschinen, Funktionsprinzipien von Turbomaschinen, Grundlagen der Fluid- und Thermodynamik, Erhaltungsgleichungen","assessment":"Die Prüfung erfolgt als schriftliche Klausur mit einer Bearbeitungszeit von 90 Minuten. Ein Abschnitt im Fragebogenstil prüft die Fähigkeit der Studierenden, die Grundlagen der","expectedKnowledge":"Flugantriebe und Gasturbinen"}}},
  {"code":"AE4ASM001","name":"Design of Lightweight Structures I: Composites and Metals","ec":3,"quarters":[1],"span":1,"type":"core","tracks":["ASM"],"tags":["composites","metals"],"prereqs":[],"desc":"Overview of composite materials, lightweight design principles, material properties, manufacturing processes, and structural behavior including stress analysis in laminated composites."},
  {"code":"AE4ASM002","name":"Designing Materials with Aerospace Specific Properties","ec":3,"quarters":[1],"span":1,"type":"core","tracks":["ASM"],"tags":["materials"],"prereqs":[],"desc":"Reverse material engineering: linking material structure, properties, and functionality to support development of new aerospace materials."},
  {"code":"AE4ASM003","name":"Linear Modelling (incl. F.E.M)","ec":3,"quarters":[1],"span":1,"type":"core","tracks":["ASM"],"tags":["FEM","modelling"],"prereqs":[],"desc":"Finite element analysis fundamentals combined with practical skills to model real-world structural problems and predict behavior accurately."},
  {"code":"AE4ASM004","name":"Manufacturing of Aerospace Structures and Materials","ec":3,"quarters":[1],"span":1,"type":"core","tracks":["ASM"],"tags":["manufacturing"],"prereqs":[],"desc":"Manufacturing processes for metallic and composite parts, assembly of large substructures, quality control and organisation principles."},
  {"code":"AE4ASM005","name":"Fatigue of Structures and Materials","ec":3,"quarters":[1],"span":1,"type":"core","tracks":["ASM"],"tags":["fatigue"],"prereqs":[],"desc":"Fatigue phenomena including stress concentrations, residual stresses, crack growth and delamination, stress intensity factors and fatigue under variable loading."},
  {"code":"AE4ASM106","name":"Stability and Analysis of Structures I","ec":3,"quarters":[2],"span":1,"type":"profile","tracks":["ASM"],"tags":["stability"],"prereqs":["AE4ASM003"],"desc":"Analytical and numerical methods for modeling aerospace structures under mechanical loads with strong focus on buckling and stability analysis."},
  {"code":"AE4ASM108","name":"Experimental Techniques and NDT","ec":3,"quarters":[2],"span":1,"type":"profile","tracks":["ASM"],"tags":["NDT"],"prereqs":[],"desc":"Sensors for experimental mechanics, non-destructive testing, and structural health monitoring with signal processing and control algorithms."},
  {"code":"AE4ASM109","name":"Mechanics and Structural Health Monitoring of Composite Structures","ec":5,"quarters":[3],"span":1,"type":"profile","tracks":["ASM"],"tags":["SHM"],"prereqs":["AE4ASM001","AE4ASM003"],"desc":"Classical Lamination Theory, progressive damage analysis, reliability, uncertainty quantification, structural health monitoring, and buckling of composite plates."},
  {"code":"AE4ASM506","name":"Fundamentals of Aeroelasticity","ec":3,"quarters":[3],"span":1,"type":"profile","tracks":["ASM","AWE","FPP"],"tags":["aeroelasticity"],"prereqs":["AE4ASM003"],"desc":"Physical and analytical foundations of aeroelasticity: interactions between aerodynamic, elastic, and inertial forces. Flutter, divergence, and control reversal analysis."},
  {"code":"AE4130-22","name":"Aircraft Aerodynamics","ec":4,"quarters":[1],"span":2,"type":"profile","tracks":["AWE","FPP"],"tags":["aerodynamics"],"prereqs":[],"desc":"Boundary layer theory, flow separation, lift and drag fundamentals, airfoil analysis using CFD and wind tunnel examples, winglets and high-lift systems."},
  {"code":"AE4180","name":"Flow Measurement Techniques","ec":3,"quarters":[3],"span":2,"type":"profile","tracks":["AWE","FPP"],"tags":["flow measurement"],"prereqs":[],"desc":"Experimental aerodynamic analysis: Laser Doppler Anemometry, Hot Wire Anemometry, Particle Image Velocimetry, and Infra-Red Thermography."},
  {"code":"AE4135","name":"Rotor/Wake Aerodynamics","ec":4,"quarters":[3],"span":2,"type":"core","tracks":["AWE"],"tags":["rotor"],"prereqs":[],"desc":"Rotary wing aerodynamics for helicopters, wind turbines and propulsion systems: actuator disk theory, blade element methods, vortex wake structures, dynamic stall."},
  {"code":"AE4143","name":"Hypersonic Aerodynamics","ec":3,"quarters":[2],"span":2,"type":"elective","tracks":["AWE","SP"],"tags":["hypersonic","aerodynamics"],"prereqs":[],"desc":"Hypersonic flow: inviscid and viscous flow, surface inclination methods, heat transfer, radiation effects, high temperature effects, and rarefied gasdynamics."},
  {"code":"AE4202","name":"CFD for Aerospace Engineers","ec":3,"quarters":[1],"span":1,"type":"core","tracks":["AWE","FPP"],"tags":["CFD"],"prereqs":[],"desc":"Core models for turbulent fluid flows, turbulence theory, grid generation, discretization methods, and validation with ANSYS CFX and OpenFOAM tutorials."},
  {"code":"AE4136-24","name":"CFD 2: Discretization Techniques","ec":5,"quarters":[2],"span":1,"type":"profile","tracks":["AWE","FPP"],"tags":["CFD"],"prereqs":["AE4202"],"desc":"Principles for approximating PDEs using finite difference, finite volume, and finite element methods. Students develop a simple Navier-Stokes solver."},
  {"code":"AE4139","name":"CFD 3: Large Eddy Simulation","ec":3,"quarters":[3],"span":1,"type":"elective","tracks":["AWE"],"tags":["CFD"],"prereqs":["AE4202"],"desc":"Turbulence, scale separation, spectral turbulence theory, subgrid-scale models for LES, resolution requirements, numerical methods, and case studies."},
  {"code":"AE4260A","name":"Fundamentals of Aeroacoustics","ec":2,"quarters":[2],"span":1,"type":"elective","tracks":["AWE"],"tags":["aeroacoustics"],"prereqs":[],"desc":"Modeling and predicting aerodynamic noise generation and propagation in propulsion, wind energy, and aerodynamics applications."},
  {"code":"AE4320","name":"System Identification of Aerospace Vehicles","ec":4,"quarters":[3],"span":1,"type":"elective","tracks":["CO"],"tags":["system identification"],"prereqs":["AE4304"],"desc":"Aircraft system identification: developing aerodynamic models from CFD, wind tunnel tests, and flight data through parameter estimation and validation."},
  {"code":"AE4431-23","name":"Aircraft Noise","ec":3,"quarters":[1],"span":1,"type":"profile","tracks":["CO","FPP"],"tags":["noise"],"prereqs":[],"desc":"Aircraft noise fundamentals: acoustic physics, signal analysis, noise sources including propulsion and airframe aerodynamics, with hands-on microphone data analysis."},
  {"code":"WM0324LR","name":"Ethics and Engineering for AE","ec":3,"quarters":[2,3],"span":1,"type":"core","tracks":["ASM","AWE","CO","FPP","SP"],"tags":["ethics"],"prereqs":[],"desc":"Introduces key theories and concepts in the ethics of technology and their practical relevance for real engineering cases."}
]`);

const rowFor = (code) => CATALOGUE.find((course) => course.code === code);
const codesOf = (outcome) => outcome.hits.map((hit) => hit.code);
const hitFor = (outcome, code) => outcome.hits.find((hit) => hit.code === code);

describe("getIndex", () => {
  it("memoises on array identity, not on contents", () => {
    const a = CATALOGUE.slice(0, 6);
    const b = CATALOGUE.slice(0, 6);
    expect(getIndex(a)).toBe(getIndex(a));
    expect(getIndex(b)).not.toBe(getIndex(a));
  });

  it("hands back a usable handle before the index exists, and says so synchronously", () => {
    // The whole point of the sync handle: the caller can decide to fall back
    // without awaiting anything. That fallback lives in the hook, not here.
    const handle = getIndex(CATALOGUE.slice(0, 4));
    expect(handle.isReady()).toBe(false);
    expect(handle.searchStrict("aerodynamics")).toBeNull();
    expect(handle.searchRescue("aerodynamics")).toBeNull();
  });
});

describe("searching a real catalogue sample", () => {
  let index;

  beforeAll(async () => {
    index = getIndex(CATALOGUE);
    await index.whenReady();
  });

  it("indexes every row, including the two that carry no prose at all", () => {
    // THESIS and ED110229 have no desc, no assessment and no expectedKnowledge.
    // Building must not throw on them, and they must still be findable.
    expect(index.buildError).toBeNull();
    expect(index.isReady()).toBe(true);
    expect(index.size).toBe(CATALOGUE.length);
    expect(rowFor("THESIS").desc).toBeUndefined();
    expect(rowFor("ED110229").assessment).toBeUndefined();
    expect(codesOf(index.searchStrict("Lunar"))).toContain("ED110229");
    expect(codesOf(index.searchStrict("Masterarbeit"))).toContain("THESIS");
  });

  // Regression: umlauts used to split German words in two, so "Strömungsmechanik"
  // could not be found by that word, with or without the umlaut.
  it("finds a German name by its umlaut word, typed with or without the umlaut", () => {
    for (const q of ["Strömungsmechanik", "Stromungsmechanik", "strömungsmechanik praktikum"]) {
      expect(codesOf(index.searchStrict(q))).toContain("MW1846");
    }
    expect(codesOf(index.searchStrict("Aeroelastizitat"))).toContain("MW2228");
  });

  // 07 §5 S1.1: the keyboard-less German spelling (oe for ö) reaches the same
  // German word, through the German fields only.
  it("finds a German name typed with an ASCII digraph for the umlaut", () => {
    expect(codesOf(index.searchStrict("Stroemungsmechanik"))).toContain("MW1846");
    expect(codesOf(index.searchStrict("numerische stroemung"))).toContain("MW1846");
    expect(codesOf(index.searchStrict("Aeroelastizitaet"))).toContain("MW2228");
  });

  it("discovers the per-language fields at runtime instead of hardcoding them", () => {
    expect(index.fields).toEqual(
      expect.arrayContaining([
        "code",
        "name",
        "tags",
        "desc",
        "assessment",
        "expectedKnowledge",
        "name_de",
        "tags_de",
        "desc_de",
        "assessment_de",
        "expectedKnowledge_de",
      ])
    );
    // `id` duplicates `code`; indexing it would double-count every match.
    expect(index.fields).not.toContain("id");
  });

  it("survives the typo aerodyanmics and still finds Aerodynamics", () => {
    expect(codesOf(index.searchStrict("aerodyanmics"))).toContain("MW0007");
  });

  it("finds a Structures course from the word structural", () => {
    expect(codesOf(index.searchStrict("structural"))).toContain("AE4ASM106");
  });

  it("reaches an unmanned-aerial course from uav, through the shared lexicon", () => {
    const out = index.searchStrict("uav");
    expect(codesOf(out)).toContain("MW2221");

    // MW2221 never writes the acronym — it says "unmanned aerial vehicles" —
    // so the only path from the query "uav" to this course is the lexicon's
    // acronym expansion, which is the same map the server-side AI retrieval
    // uses. The match metadata proves which terms actually did the work.
    expect(JSON.stringify(rowFor("MW2221")).toLowerCase()).not.toMatch(/\buavs?\b/);
    expect(Object.keys(hitFor(out, "MW2221").match)).toEqual(expect.arrayContaining(["unmanned", "aerial"]));
  });

  it("does NOT reach Unmanned Aerial Systems from drones — a documented gap, not a solved case", () => {
    // "drone" is a synonym, not a word form or an acronym, and nothing in the
    // lexicon knows that. Pinned here honestly: closing it is semantic-search
    // work nobody has done yet, and this test should go red if someone claims
    // otherwise without doing it.
    expect(JSON.stringify(rowFor("LRG2200")).toLowerCase()).not.toContain("drone");
    expect(codesOf(index.searchStrict("drones"))).not.toContain("LRG2200");
    expect(codesOf(index.searchRescue("drones"))).not.toContain("LRG2200");
  });

  it("matches CFD courses without fuzzy-matching the three-letter code CAD", () => {
    // minisearch would allow one edit even on a 3-character term
    // (Math.round(3 * 0.2) === 1), which is exactly "cfd" -> "cad". The guard
    // has to hold in the rescue pass too, where OR means a single stray term
    // is enough to surface a wrong course.
    const strict = codesOf(index.searchStrict("CFD"));
    expect(strict).toContain("MW1628");
    expect(strict).toContain("AE4202");
    expect(strict).not.toContain("MW0265");
    expect(codesOf(index.searchRescue("CFD"))).not.toContain("MW0265");
  });

  it("does not answer a module code with the codes next to it", () => {
    // A code is an identifier: AE4ASM001 means that course and no other, even
    // though 002 through 005 are one character away and minisearch would allow
    // two edits on a nine-character term. Typing MW0007 against the full TUM
    // catalogue used to return twelve courses this way.
    const out = codesOf(index.searchStrict("AE4ASM001"));
    expect(out).toEqual(["AE4ASM001"]);

    // And a code that exists nowhere returns nothing, rather than the nearest
    // few — "no such course" is the honest answer to a mistyped code.
    expect(codesOf(index.searchStrict("AE4ASM007"))).toEqual([]);
  });

  it("still lists a code family from a partial code, because prefix is not fuzzy", () => {
    // The fix removes typo tolerance from codes, not prefix matching: a student
    // typing the start of a code to see that family is doing something real.
    const out = codesOf(index.searchStrict("AE4ASM0"));
    expect(out).toEqual(expect.arrayContaining(["AE4ASM001", "AE4ASM002", "AE4ASM005"]));
  });

  it("pins an exact module code first, whatever the score, and only once", () => {
    const out = index.searchStrict("  mw0007 ");
    expect(out.hits[0].code).toBe("MW0007");
    expect(out.hits[0].pinned).toBe(true);
    expect(out.hits[0].fields).toContain("code");
    expect(out.hits.filter((hit) => hit.code === "MW0007")).toHaveLength(1);
  });

  it("finds a course whose German description matched", () => {
    const out = index.searchStrict("Laminattheorie");
    expect(codesOf(out)).toContain("MW1393");
    // The English description says "Classical Laminate Theory"; the word the
    // student typed exists only in the German one, so the hit has to name
    // desc_de as the field it came from — feature J needs exactly that, and it
    // is also what proves the two languages are separate index fields.
    expect(rowFor("MW1393").desc.toLowerCase()).not.toContain("laminattheorie");
    expect(hitFor(out, "MW1393").fields).toContain("desc_de");
  });

  it("rescues a query that no single course satisfies", () => {
    // The trailing number keeps soft AND out of it (a query carrying a digit
    // is never relaxed — see the next test), so strict stays empty and this
    // exercises the rescue pass alone.
    expect(index.searchStrict("hypersonic laminattheorie 2099").hits).toHaveLength(0);
    const rescued = codesOf(index.searchRescue("hypersonic laminattheorie 2099"));
    expect(rescued).toContain("AE4143");
    expect(rescued).toContain("MW1393");
  });

  // 07 §5 S1.3: soft AND. Strict found nothing, so the word more courses
  // contain is dropped and the search runs again, labelled "relaxed".
  it("relaxes a query no single course satisfies by dropping its most common word", () => {
    const out = index.searchStrict("hypersonic laminattheorie");
    expect(out.mode).toBe("relaxed");
    expect(out.hits.length).toBeGreaterThan(0);
  });

  it("never relaxes a code-shaped query", () => {
    expect(index.searchStrict("MW 9999").mode).toBe("strict");
  });

  it("drops filler words that say what the student wants, not what it is about", () => {
    const plain = codesOf(index.searchStrict("aerodynamics"));
    expect(codesOf(index.searchStrict("courses about aerodynamics"))).toEqual(plain);
    expect(codesOf(index.searchStrict("Kurs über Aerodynamik"))).toEqual(codesOf(index.searchStrict("Aerodynamik")));
    // "to" sits in nearly every title ("Introduction to …"), so as a required
    // word it scored like a title match on courses that matched nothing else.
    expect(codesOf(index.searchStrict("I want to learn about aerodynamics"))).toEqual(plain);
    expect(codesOf(index.searchStrict("what is aerodynamics"))).toEqual(plain);
  });

  it("returns course codes and match metadata only, never course text", () => {
    const hit = index.searchStrict("aerodynamics").hits[0];
    expect(Object.keys(hit).sort()).toEqual([
      "code",
      "fields",
      "match",
      "matchedTerms",
      "pinned",
      "queryTerms",
      "score",
    ]);
  });

  it("takes field weights from the config at query time, so one index serves any tenant", () => {
    const zeroed = { weights: { code: 0, name: 0, tags: 0, desc: 0, assessment: 0, expectedKnowledge: 0 } };
    expect(index.searchStrict("aerodynamics", { config: zeroed }).hits).toHaveLength(0);
    expect(index.searchStrict("aerodynamics").hits.length).toBeGreaterThan(0);

    const codeOnly = { weights: { code: 10, name: 0, tags: 0, desc: 0, assessment: 0, expectedKnowledge: 0 } };
    expect(codesOf(index.searchStrict("aerodynamics", { config: codeOnly }))).toHaveLength(0);
  });

  it("returns nothing for an empty query rather than everything", () => {
    expect(index.searchStrict("   ").hits).toHaveLength(0);
    expect(index.searchRescue("").hits).toHaveLength(0);
  });
});

describe("acronym expansions rank below written words (07 §5 S1.5)", () => {
  const ROWS = [
    { code: "C1", name: "Applied CFD", desc: "Numerical fluid mechanics on unstructured grids." },
    { code: "D1", name: "Flight Dynamics", desc: "Stability and control of aircraft." },
    { code: "F1", name: "FEM for Turbomachinery", desc: "Blades and discs." },
  ];
  let index;

  beforeAll(async () => {
    index = getIndex(ROWS);
    await index.whenReady();
  });

  it("ranks the course that writes 'dynamics' above the one that only writes CFD", () => {
    // 07 §2.4: "dynamics" ranked Applied CFD first through its index-time
    // cfd -> computational fluid dynamics expansion at title weight.
    const out = codesOf(index.searchStrict("dynamics"));
    expect(out[0]).toBe("D1");
    expect(out).toContain("C1");
  });

  it("still reaches a course by the phrase its acronym stands for", () => {
    expect(codesOf(index.searchStrict("computational fluid dynamics"))[0]).toBe("C1");
    expect(codesOf(index.searchStrict("finite element method"))).toEqual(["F1"]);
  });

  it("keeps expansions out of the field the course wrote, and scores a typed acronym as typed", () => {
    const hit = index.searchStrict("CFD").hits.find((h) => h.code === "C1");
    expect(hit.match.cfd).toEqual(["name"]);
    expect(hit.match.computational).toEqual(["expansions"]);
  });
});

describe("soft AND (07 §5 S1.3)", () => {
  const ROWS = [
    { code: "A1", name: "Rocket Propulsion", desc: "Liquid engines." },
    { code: "B1", name: "Rocket Science History", desc: "Early launches." },
    { code: "C1", name: "Electric Propulsion", desc: "Ion thrusters." },
    { code: "D1", name: "Propulsion Systems", desc: "Gas turbines." },
  ];
  let index;

  beforeAll(async () => {
    index = getIndex(ROWS);
    await index.whenReady();
  });

  it("keeps the courses that match every word first, then adds the rarer word's other courses", () => {
    // Strict finds only A1 (< 3). "propulsion" is in three courses, "rocket"
    // in two, so the common word is dropped: B1 joins BELOW A1, and the
    // propulsion-only courses do not.
    const out = index.searchStrict("rocket propulsion");
    expect(out.mode).toBe("relaxed");
    expect(codesOf(out)).toEqual(["A1", "B1"]);
  });

  it("leaves a query alone when strict already found enough", () => {
    const out = index.searchStrict("propulsion");
    expect(out.mode).toBe("strict");
    expect(codesOf(out)).toHaveLength(3);
  });
});

describe("German compounds (07 §5 S1.2)", () => {
  // Shaped like TUM: English base fields, German names, and the part words
  // each written twice somewhere so the corpus vocabulary knows them.
  const ROWS = [
    {
      code: "MW1846",
      name: "Computational Fluid Dynamics - Practical Course",
      i18n: { de: { name: "Numerische Strömungsmechanik - Praktikum", desc: "Strömung und Mechanik." } },
    },
    {
      code: "MW0063",
      name: "Aerospace Structures",
      i18n: { de: { name: "Luft- und Raumfahrtstrukturen", desc: "Mechanik dünnwandiger Strukturen und Strömung." } },
    },
    {
      code: "MW1393",
      name: "Analysis and Design of Composite Structures",
      i18n: {
        de: { name: "Analyse von Faserverbundstrukturen", desc: "Faser und Verbund; Strukturen aus Faser-Verbund." },
      },
    },
    { code: "MW0007", name: "Aerodynamics of Aircraft 1", i18n: { de: { name: "Flugzeugaerodynamik 1" } } },
  ];
  let index;

  beforeAll(async () => {
    index = getIndex(ROWS);
    await index.whenReady();
  });

  it("finds a course by one part of a compound in its German name", () => {
    const out = index.searchStrict("Mechanik");
    expect(codesOf(out)).toContain("MW1846");
    expect(hitFor(out, "MW1846").fields).toContain("nameParts_de");
  });

  it("splits a typed compound the catalogue never writes, and needs every part", () => {
    // "Faserverbund" appears nowhere verbatim: it only matches through its
    // parts, and only where both of them are.
    expect(codesOf(index.searchStrict("Faserverbund"))).toEqual(["MW1393"]);
  });
});

describe("German compounds the catalogue writes often (07 §5 S1.2)", () => {
  // Five courses write "Satellitennavigation"; G1 only says "Satelliten" and
  // "Navigation". Before, five writing courses switched the query-side split
  // off entirely, so one more course writing the compound (#245) made G1
  // vanish from the results.
  const writes = (code) => ({
    code,
    name: `Course ${code}`,
    i18n: { de: { name: "Satellitennavigation", desc: "Satelliten und Navigation." } },
  });
  const ROWS = [
    ...["S1", "S2", "S3", "S4", "S5"].map(writes),
    { code: "G1", name: "Precise Orbits", i18n: { de: { name: "Bahnen", desc: "Navigation mit Satelliten." } } },
    { code: "X1", name: "Unrelated", i18n: { de: { name: "Werkstoffe", desc: "Navigation zur See." } } },
  ];
  let index;

  beforeAll(async () => {
    index = getIndex(ROWS);
    await index.whenReady();
  });

  it("still reaches a course that only writes the parts, below every course that writes the compound", () => {
    const out = codesOf(index.searchStrict("Satellitennavigation"));
    expect(out.slice(0, 5).sort()).toEqual(["S1", "S2", "S3", "S4", "S5"]);
    expect(out[5]).toBe("G1");
    expect(out).not.toContain("X1");
  });
});

describe("module codes written inside prose", () => {
  // TUM states prerequisites as free text, so a course's expectedKnowledge
  // names other modules by code. That is why keeping fuzzy off the `code` field
  // was not enough on its own: searching MW0007 against the full catalogue
  // still returned six courses, all of them reached by fuzzy-matching the code
  // the student typed against a *different* code sitting in someone's
  // prerequisite sentence. No row in the 40-course sample above happens to
  // write a code in its text, so this shape gets its own fixture.
  const ROWS = [
    { id: "MW0007", code: "MW0007", name: "Aerodynamics of Aircraft 1", desc: "Potential flow and airfoil theory." },
    {
      id: "MW0571",
      code: "MW0571",
      name: "Practical Course ERP",
      desc: "Enterprise resource planning in production.",
      expectedKnowledge: "Attendance of MW0571 assumes MW0097 and MW0284.",
    },
  ];
  let index;

  beforeAll(async () => {
    index = getIndex(ROWS);
    await index.whenReady();
  });

  it("does not fuzzy-match a typed code against a code quoted in another course's prerequisites", () => {
    expect(index.searchStrict("MW0007").hits.map((hit) => hit.code)).toEqual(["MW0007"]);
    expect(index.searchRescue("MW0007").hits.map((hit) => hit.code)).toEqual(["MW0007"]);
  });

  it("still finds the course that names a code exactly, which is how a student asks what needs it", () => {
    const out = index.searchStrict("MW0097");
    expect(out.hits.map((hit) => hit.code)).toEqual(["MW0571"]);
    expect(out.hits[0].fields).toEqual(["expectedKnowledge"]);
  });

  // 07 §2.4 / §5 S1.4: "MW 0007" answered MW2315 on the full catalogue.
  it("pins a module code typed with a space in it", () => {
    const out = index.searchStrict("MW 0007");
    expect(out.hits.map((hit) => hit.code)).toEqual(["MW0007"]);
    expect(out.hits[0].pinned).toBe(true);
  });
});

describe("numbers and short prefixes (07 §5 S1.4)", () => {
  const ROWS = [
    { code: "X1", name: "Flight Test 2019", desc: "Campaign data." },
    { code: "X2", name: "Flight Test 2018", desc: "Campaign data." },
    { code: "X3", name: "Kinematics", desc: "Motion of rigid bodies." },
    { code: "X4", name: "AI in Production", i18n: { de: { name: "KI in der Produktion" } } },
  ];
  let index;

  beforeAll(async () => {
    index = getIndex(ROWS);
    await index.whenReady();
  });

  it("matches a digits-only term exactly, never one digit off", () => {
    expect(codesOf(index.searchStrict("2019"))).toEqual(["X1"]);
  });

  it("does not prefix-match a two-letter last word", () => {
    expect(codesOf(index.searchStrict("KI"))).toEqual(["X4"]);
    expect(codesOf(index.searchStrict("kin"))).toEqual(["X3"]);
  });
});
