// @vitest-environment jsdom
// "Download my data": calls /api/my-data with the Clerk token, saves the
// response as vetta-my-data-<date>.json, and revokes the object URL.

import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("./apiFetch.js", () => ({
  apiFetch: vi.fn(),
  getClerkToken: vi.fn(),
}));

import { apiFetch, getClerkToken } from "./apiFetch.js";
import { downloadMyData } from "./myDataExport.js";

let clicked;

beforeEach(() => {
  vi.useFakeTimers();
  clicked = [];
  URL.createObjectURL = vi.fn(() => "blob:mock-url");
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function () {
    clicked.push({ href: this.getAttribute("href"), download: this.download, inDom: document.body.contains(this) });
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("fetches /api/my-data with the Clerk token and saves it as a dated JSON file", async () => {
  apiFetch.mockResolvedValueOnce({ exportedAt: "2026-10-04T12:00:00.000Z", format: "vetta-my-data/1", user: null });
  await downloadMyData();

  expect(apiFetch).toHaveBeenCalledWith("/api/my-data", { getToken: getClerkToken });
  const blob = URL.createObjectURL.mock.calls[0][0];
  expect(blob.type).toBe("application/json");
  expect(JSON.parse(await blob.text()).format).toBe("vetta-my-data/1");
  expect(clicked).toEqual([{ href: "blob:mock-url", download: "vetta-my-data-2026-10-04.json", inDom: true }]);
  // The temporary link is gone, and the URL is released once the click has had its tick.
  expect(document.querySelector("a[download]")).toBeNull();
  vi.runAllTimers();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:mock-url");
});

it("rethrows a failed request without creating a download", async () => {
  apiFetch.mockRejectedValueOnce(new Error("Unauthorized"));
  await expect(downloadMyData()).rejects.toThrow("Unauthorized");
  expect(URL.createObjectURL).not.toHaveBeenCalled();
  expect(clicked).toEqual([]);
});
