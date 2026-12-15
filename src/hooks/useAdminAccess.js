// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// What AdminGuard learned from /api/admin/whoami, handed to the admin tree.
// Defaults to non-owner so anything rendered outside the guard fails closed.

import { createContext, useContext } from "react";

export const AdminAccessContext = createContext({ isOwner: false });

export function useAdminAccess() {
  return useContext(AdminAccessContext);
}
