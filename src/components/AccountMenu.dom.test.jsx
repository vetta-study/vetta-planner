// @vitest-environment jsdom
// AccountMenu for an ID account vs a normal account
// (docs/plans/2026-09-23-pseudonymous-pilot-accounts.md S6, S9). The normal
// case is the zero-change proof: same labels, same items, same order.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountMenu } from "./AccountMenu.jsx";

const handlers = () => ({
  onToggle: vi.fn(),
  onAccountSettings: vi.fn(),
  onSignOut: vi.fn(),
  onDownloadData: vi.fn(),
  onDeleteAccount: vi.fn(),
});

function mountMenu(email, h = handlers()) {
  render(
    <AccountMenu
      clerkUser={{ firstName: null, primaryEmailAddress: { emailAddress: email } }}
      open
      isTUDelft={false}
      menuItemStyle={{}}
      {...h}
    />
  );
  return h;
}

const itemNames = () => Array.from(screen.getByRole("menu").querySelectorAll("button"), (b) => b.textContent);

beforeEach(() => {
  localStorage.clear();
  window.history.pushState({}, "", "/tudelft-ide");
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  window.history.pushState({}, "", "/");
});

describe("AccountMenu", () => {
  it("normal account: unchanged — email header and label, Account settings, no key item", () => {
    const h = mountMenu("alice@tudelft.nl");
    expect(screen.getByRole("button", { name: "Account menu, signed in as alice@tudelft.nl" })).toBeTruthy();
    expect(screen.getByTitle("Signed in as alice@tudelft.nl")).toBeTruthy();
    expect(screen.getByText("alice@tudelft.nl")).toBeTruthy();
    expect(itemNames()).toEqual(["Account settings", "Sign out", "Download my data", "Delete account"]);
    fireEvent.click(screen.getByRole("button", { name: "Account settings" }));
    expect(h.onAccountSettings).toHaveBeenCalledTimes(1);
  });

  it("ID account: 'ID account · <label>', no Account settings, no address anywhere", () => {
    mountMenu("s-7kq4m9xp@anon.vetta.study");
    expect(screen.getByRole("button", { name: "Account menu, ID account" })).toBeTruthy();
    expect(screen.getByTitle("ID account")).toBeTruthy();
    expect(screen.getByText("ID account · s-7kq4m9xp")).toBeTruthy();
    expect(itemNames()).toEqual(["Sign out", "Download my data", "Delete account"]);
    expect(document.body.textContent).not.toContain("anon.vetta.study");
  });

  it("ID account with a key stored on this device: 'Show my key' opens it with Copy", () => {
    localStorage.setItem("aePlanner.pseudoKey.tudelft-ide", "ABCD-EFGH-JKMN-PQRS-TVWX");
    mountMenu("s-7kq4m9xp@anon.vetta.study");
    expect(itemNames()).toEqual(["Show my key", "Sign out", "Download my data", "Delete account"]);
    fireEvent.click(screen.getByRole("button", { name: "Show my key" }));
    const dialog = screen.getByRole("dialog", { name: "Your personal key" });
    expect(dialog.textContent).toContain("ABCD-EFGH-JKMN-PQRS-TVWX");
    expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Download my data sits next to Delete account and forwards the click", () => {
    const h = mountMenu("alice@tudelft.nl");
    const names = itemNames();
    expect(names.indexOf("Download my data")).toBe(names.indexOf("Delete account") - 1);
    fireEvent.click(screen.getByRole("button", { name: "Download my data" }));
    expect(h.onDownloadData).toHaveBeenCalledTimes(1);
    expect(h.onDeleteAccount).not.toHaveBeenCalled();
  });
});
