// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

import { useAuth } from "@clerk/clerk-react";
import { useState } from "react";
import { useParams } from "react-router-dom";
import { AdminShell, SegTabs } from "../components/AdminShell.jsx";
import CatalogueTab from "./adminCoursesCatalog/CatalogueTab.jsx";
import ImportTab from "./adminCoursesCatalog/ImportTab.jsx";

const TABS = [
  { id: "catalogue", label: "Catalogue" },
  { id: "import", label: "Import" },
];

// ── Main component ─────────────────────────────────────────────────────────
export default function AdminCoursesCatalog() {
  const { slug } = useParams();
  const { getToken } = useAuth();
  const [activeTab, setActiveTab] = useState("catalogue");

  return (
    <AdminShell slug={slug} title="Courses">
      <SegTabs tabs={TABS} active={activeTab} onChange={setActiveTab} label="Course catalogue" />
      {activeTab === "catalogue" ? (
        <CatalogueTab slug={slug} getToken={getToken} />
      ) : (
        <ImportTab slug={slug} getToken={getToken} />
      )}
    </AdminShell>
  );
}
