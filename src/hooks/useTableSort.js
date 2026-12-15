// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

import { useState } from "react";

// Shared sort-column/sort-order state for an admin table. Matches the toggle
// semantics in AdminUsers.jsx, AdminPlans.jsx and CatalogueTab.jsx:
// clicking the active column flips its order; clicking a different column
// switches to it and resets to the order specified by resetOrder.
//
// @param {string} defaultCol - initial sort column
// @param {string} [defaultOrder="asc"] - initial sort order
// @param {string} [resetOrder="asc"] - order applied when switching to a different column
export function useTableSort(defaultCol, defaultOrder = "asc", resetOrder = "asc") {
  const [sortCol, setSortCol] = useState(defaultCol);
  const [sortOrder, setSortOrder] = useState(defaultOrder);

  const toggle = (col) => {
    if (sortCol === col) {
      setSortOrder((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortCol(col);
      setSortOrder(resetOrder);
    }
  };

  return { sortCol, sortOrder, toggle };
}
