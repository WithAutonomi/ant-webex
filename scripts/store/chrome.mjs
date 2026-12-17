import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { chromeId } from "./release.mjs";

export async function publishChrome(path, version, target, env) {
  if (!["trustedTesters", "default"].includes(target)) throw new Error("Choose trustedTesters or default for Chrome");
  if (env.CWS_EXTENSION_ID !== chromeId) throw new Error("CWS_EXTENSION_ID does not match the Autonomi listing");
  const token = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      client_id: env.CWS_CLIENT_ID,
      client_secret: env.CWS_CLIENT_SECRET,
      refresh_token: env.CWS_REFRESH_TOKEN,
      grant_type: "refresh_token",
    }),
  });
  if (!token.ok) throw new Error(`Chrome OAuth request failed (HTTP ${token.status})`);
  const { access_token } = await token.json();
  if (!access_token) throw new Error("Chrome OAuth response missing token");

  const item = `/chromewebstore/v1.1/items/${chromeId}`;
  async function request(path, options = {}) {
    const url = new URL(path, "https://www.googleapis.com");
    // Google enables this parameter in January and requires it from April 6, 2027.
    if (Date.now() >= Date.UTC(2027, 0, 12)) url.searchParams.set("acknowledgeDeprecation", "true");
    const response = await fetch(url.href, {
      ...options,
      headers: { Authorization: `Bearer ${access_token}`, "x-goog-api-version": "2", ...options.headers },
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(`Chrome Web Store (HTTP ${response.status}): ${error.error?.message ?? "request failed"}`);
    }
    const result = await response.json();
    if ((result.id ?? result.item_id) !== chromeId) throw new Error("Unexpected Chrome Web Store item");
    if (result.itemError?.length) throw new Error(`Chrome upload errors: ${JSON.stringify(result.itemError)}`);
    return result;
  }

  let upload = await request(`/upload${item}?uploadType=media`, {
    method: "PUT",
    headers: { "Content-Type": "application/zip" },
    body: await readFile(path),
  });
  for (let attempt = 0; upload.uploadState === "IN_PROGRESS" && attempt < 60; attempt++) {
    await sleep(5000);
    upload = await request(`${item}?projection=DRAFT`);
  }
  if (upload.uploadState !== "SUCCESS") throw new Error(`Chrome upload failed: ${upload.uploadState}`);

  const { status } = await request(`${item}/publish?publishTarget=${target}`, { method: "POST" });
  if (!Array.isArray(status) || !status.length || status.some((code) => !["OK", "ITEM_PENDING_REVIEW"].includes(code))) {
    throw new Error(`Unexpected Chrome submission status: ${JSON.stringify(status)}`);
  }
  console.log(`Chrome ${version} (${target}): ${status.join(", ")}`);
}
