// "Download my data" (GDPR Art. 15/20): fetches /api/my-data and saves it as
// a JSON file. The server already sends Content-Disposition, but apiFetch
// reads the body as JSON, so the browser never sees that header as a
// navigation — the file is rebuilt here and saved through a temporary <a download>.

import { apiFetch, getClerkToken } from "./apiFetch.js";

export async function downloadMyData() {
  const data = await apiFetch("/api/my-data", { getToken: getClerkToken });
  const day = String(data?.exportedAt || new Date().toISOString()).slice(0, 10);
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `vetta-my-data-${day}.json`;
  document.body.appendChild(a);
  try {
    a.click();
  } finally {
    a.remove();
    // Revoke on the next tick: some browsers start the download asynchronously
    // after click() and a synchronous revoke cancels it.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}
