// @vitest-environment jsdom
// The Users tab's last-access filter and login count.
//
// The risk here is arithmetic that looks right and reads wrong: "never
// accessed" has to be reachable as its own answer rather than silently
// disappearing from every date window, the custom range has to be inclusive of
// both whole days in the reader's own timezone, and ascending sort on a date
// column has to keep never-accessed rows in the table instead of dropping them.

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../lib/apiFetch.js";
import AdminUsers from "./AdminUsers.jsx";

vi.mock("@clerk/clerk-react", () => ({
  useAuth: () => ({ getToken: async () => "token", userId: "me" }),
}));
vi.mock("../lib/apiFetch.js", () => ({ apiFetch: vi.fn() }));
vi.mock("../hooks/useAdminTenant.js", () => ({
  useAdminTenant: () => ({ trackWord: "track", intakeEnabled: false, featureFlags: {}, rulesConfig: {} }),
}));
// Placeholder for useAdminFetch mock - will be set up dynamically in each test
let mockUseAdminFetchData = null;
vi.mock("../hooks/useAdminFetch.js", () => ({
  useAdminFetch: () => ({
    data: mockUseAdminFetchData,
    loading: mockUseAdminFetchData === null,
    error: null,
    reload: () => {},
  }),
}));
// AdminShell is chrome (nav, tenant header) with its own data loads; the tab
// body is what this file is about.
vi.mock("../components/AdminShell.jsx", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, AdminShell: ({ children }) => <div>{children}</div> };
});

const DAY = 86400000;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();

const USERS = [
  {
    userId: "u1",
    email: "recent@x.com",
    name: "Recent",
    role: "student",
    planCount: 1,
    visitCount: 12,
    lastSeenAt: ago(2),
  },
  {
    userId: "u2",
    email: "midway@x.com",
    name: "Midway",
    role: "student",
    planCount: 1,
    visitCount: 5,
    lastSeenAt: ago(45),
  },
  { userId: "u3", email: "never@x.com", name: "Never", role: "student", planCount: 0, visitCount: 0, lastSeenAt: null },
];

beforeEach(() => {
  apiFetch.mockResolvedValue({ users: USERS, visitGapMinutes: 30 });
  mockUseAdminFetchData = { users: USERS, visitGapMinutes: 30 };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mockUseAdminFetchData = null;
});

function mount() {
  return render(
    <MemoryRouter initialEntries={["/admin/tum/users"]}>
      <Routes>
        <Route path="/admin/:slug/users" element={<AdminUsers />} />
      </Routes>
    </MemoryRouter>
  );
}

function rows() {
  const table = screen.getByRole("table");
  return within(table)
    .getAllByRole("row")
    .slice(1)
    .map((r) => within(r).getAllByRole("cell")[0].textContent);
}

// The filter's own label and the sortable column carry the same words on
// purpose; scope the header lookup to the table so the two never trade places.
const columnHeader = (label) => within(screen.getByRole("table")).getByText(label);
const accessFilter = () => screen.getByLabelText("Last access");
const pickWindow = (value) => fireEvent.change(accessFilter(), { target: { value } });

describe("AdminUsers — logins column", () => {
  it("renders each user's visit count", async () => {
    mount();
    const table = await screen.findByRole("table");
    const recent = within(table).getByText("recent@x.com").closest("tr");
    expect(
      within(recent)
        .getAllByRole("cell")
        .map((c) => c.textContent)
    ).toContain("12");
  });

  it("shows 'never' rather than a date for a user with no recorded activity", async () => {
    mount();
    const table = await screen.findByRole("table");
    const never = within(table).getByText("never@x.com").closest("tr");
    expect(within(never).getByText("never")).toBeTruthy();
  });

  it("sorts by login count, ascending then descending", async () => {
    mount();
    await screen.findByRole("table");
    fireEvent.click(columnHeader("Logins"));
    expect(rows()).toEqual(["never@x.com", "midway@x.com", "recent@x.com"]);
    fireEvent.click(columnHeader("Logins"));
    expect(rows()).toEqual(["recent@x.com", "midway@x.com", "never@x.com"]);
  });

  // A never-accessed student sorting to the top of "oldest first" is the
  // useful reading; silently excluding them from a date sort is not.
  it("keeps never-accessed users in a last-access sort", async () => {
    mount();
    await screen.findByRole("table");
    fireEvent.click(columnHeader("Last access"));
    expect(rows()).toEqual(["never@x.com", "midway@x.com", "recent@x.com"]);
  });
});

describe("AdminUsers — last-access filter", () => {
  it("defaults to showing everyone", async () => {
    mount();
    await screen.findByRole("table");
    expect(rows()).toHaveLength(3);
  });

  it("narrows to users seen inside the chosen window", async () => {
    mount();
    await screen.findByRole("table");
    pickWindow("7");
    expect(rows()).toEqual(["recent@x.com"]);
  });

  it("'never accessed' selects exactly the users with no activity", async () => {
    mount();
    await screen.findByRole("table");
    pickWindow("never");
    expect(rows()).toEqual(["never@x.com"]);
  });

  it("custom range includes both boundary days and excludes never-accessed", async () => {
    mount();
    await screen.findByRole("table");
    pickWindow("custom");

    // Both bounds set to the calendar day of u2's last access: an exclusive
    // upper bound would render an empty table here.
    const d = new Date(Date.now() - 45 * DAY);
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    fireEvent.change(screen.getByLabelText("Accessed on or after"), { target: { value: iso } });
    fireEvent.change(screen.getByLabelText("Accessed on or before"), { target: { value: iso } });
    expect(rows()).toEqual(["midway@x.com"]);
  });

  it("says so rather than showing an empty table when nothing matches", async () => {
    mount();
    await screen.findByRole("table");
    pickWindow("1");
    await waitFor(() => {
      expect(screen.getByText(/No users match the selected role and last-access filters/)).toBeTruthy();
    });
  });

  it("combines with the role filter instead of replacing it", async () => {
    const usersWithAdmin = [
      ...USERS,
      {
        userId: "u4",
        email: "admin@x.com",
        name: "Ad",
        role: "admin",
        planCount: 0,
        visitCount: 9,
        lastSeenAt: ago(1),
      },
    ];
    const mockData = { users: usersWithAdmin, visitGapMinutes: 30 };
    apiFetch.mockResolvedValue(mockData);
    mockUseAdminFetchData = mockData;
    mount();
    await screen.findByRole("table");
    pickWindow("7");
    expect(rows()).toEqual(["admin@x.com", "recent@x.com"]); // default sort is email asc
    fireEvent.click(screen.getByRole("button", { name: "admin" }));
    expect(rows()).toEqual(["recent@x.com"]);
  });
});
