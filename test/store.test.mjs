import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { checkPackage, chromeId, firefoxId, releaseVersion } from "../scripts/store/release.mjs";
import { submit } from "../scripts/store/submit.mjs";

vi.mock("node:timers/promises", () => ({ setTimeout: async () => {} }));

const env = {
  CWS_EXTENSION_ID: "fagdbpnnkoeolafpoinopacegoljiedi",
  CWS_CLIENT_ID: "client",
  CWS_CLIENT_SECRET: "secret",
  CWS_REFRESH_TOKEN: "refresh",
  WEB_EXT_API_KEY: "issuer",
  WEB_EXT_API_SECRET: "secret",
};
let directory;
let request;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "autonomi-store-"));
  request = vi.fn();
  vi.stubGlobal("fetch", request);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  rmSync(directory, { recursive: true, force: true });
});

function archive(name, file, contents) {
  writeFileSync(join(directory, file), JSON.stringify(contents));
  execFileSync("zip", ["-q", name, file], { cwd: directory });
  return join(directory, name);
}

function packages(version = "0.3.0", id = firefoxId) {
  const prefix = `autonomi-${version}`;
  const manifest = { version: releaseVersion(version).manifestVersion };
  archive(`${prefix}.zip`, "manifest.json", { ...manifest, background: { service_worker: "background.js" } });
  archive(`${prefix}-firefox.zip`, "manifest.json", { ...manifest, browser_specific_settings: { gecko: { id } } });
  archive(`${prefix}-source.zip`, "package.json", { version });
}

function respond(...responses) {
  for (const body of responses) request.mockResolvedValueOnce(Response.json(body));
}

it("reserves four-part manifest versions for release candidates", () => {
  expect(releaseVersion("0.3.1-rc.2")).toEqual({ candidate: true, manifestVersion: "0.3.1.2" });
  for (const bad of ["0.0.0", "0.3.1.2", "0.3.1-rc.0", "01.3.1", "1.2.65536", "1.2.3-beta"]) {
    expect(() => releaseVersion(bad)).toThrow();
  }
});

it("checks all selected packages and settings before contacting either store", async () => {
  packages("0.3.0", "another@addon");
  await expect(submit("v0.3.0", "both", "default", env, directory)).rejects.toThrow("autonomi@webex");
  expect(() => checkPackage(join(directory, "autonomi-0.3.0.zip"), "chrome", "0.3.1")).toThrow("version");
  packages();
  await expect(submit("v0.3.0", "both", "default", { ...env, WEB_EXT_API_KEY: "" }, directory)).rejects.toThrow("WEB_EXT_API_KEY");
  await expect(submit("v0.3.0", "rc", "", env, directory)).rejects.toThrow("final");
  await expect(submit("v0.3.1-rc.1", "firefox", "", env, directory)).rejects.toThrow("final");
  await expect(submit("v0.3.0", "chrome", "staged", env, directory)).rejects.toThrow("trustedTesters");
  for (const id of ["", "other-listing"]) {
    await expect(submit("v0.3.0", "both", "default", { ...env, CWS_EXTENSION_ID: id }, directory))
      .rejects.toThrow("CWS_EXTENSION_ID");
  }
  expect(request).not.toHaveBeenCalled();
});

it.each([
  ["2026-12-17", ""],
  ["2027-04-06", "&acknowledgeDeprecation=true"],
])("uploads and polls the v1.1 draft before publishing to trusted testers on %s", async (date, ack) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(date));
  packages();
  respond({ access_token: "oauth" }, { id: chromeId, uploadState: "IN_PROGRESS" },
    { id: chromeId, uploadState: "SUCCESS", itemError: [] }, { item_id: chromeId, status: ["ITEM_PENDING_REVIEW"] });
  await submit("v0.3.0", "chrome", "trustedTesters", env, directory);
  const item = `chromewebstore/v1.1/items/${env.CWS_EXTENSION_ID}`;
  expect(request.mock.calls.map(([url, options]) => [options.method ?? "GET", url])).toEqual([
    ["POST", "https://oauth2.googleapis.com/token"],
    ["PUT", `https://www.googleapis.com/upload/${item}?uploadType=media${ack}`],
    ["GET", `https://www.googleapis.com/${item}?projection=DRAFT${ack}`],
    ["POST", `https://www.googleapis.com/${item}/publish?publishTarget=trustedTesters${ack}`],
  ]);
  for (const [, options] of request.mock.calls.slice(1)) {
    expect(options.headers).toMatchObject({ Authorization: "Bearer oauth", "x-goog-api-version": "2" });
  }
  expect(request.mock.calls[1][1].body).toEqual(readFileSync(join(directory, "autonomi-0.3.0.zip")));
  expect(request.mock.calls[3][1].body).toBeUndefined();
});

it.each([
  [{ id: chromeId, uploadState: "FAILURE" }, "FAILURE"],
  [{ id: chromeId, uploadState: "SUCCESS", itemError: ["Invalid manifest"] }, "Invalid manifest"],
  [{ id: "other-listing", uploadState: "SUCCESS" }, "Unexpected Chrome Web Store item"],
])("stops before publication if the Chrome upload returns %j", async (upload, error) => {
  packages();
  respond({ access_token: "oauth" }, upload);
  await expect(submit("v0.3.0", "chrome", "default", env, directory)).rejects.toThrow(error);
  expect(request).toHaveBeenCalledTimes(2);
});

it.each([
  { item_id: chromeId, status: [] },
  { item_id: chromeId, status: ["OK", "NOT_AUTHORIZED"] },
  { item_id: "other-listing", status: ["OK"] },
])("stops before Firefox if Chrome returns an invalid submission %j", async (submission) => {
  packages();
  respond({ access_token: "oauth" }, { id: chromeId, uploadState: "SUCCESS" }, submission);
  await expect(submit("v0.3.0", "both", "default", env, directory)).rejects.toThrow("Unexpected Chrome");
  expect(request).toHaveBeenCalledTimes(3);
});

it("submits a listed Firefox update with matching source after validation", async () => {
  packages();
  const upload = { uuid: "uuid", processed: true, valid: true, version: "0.3.0", channel: "listed" };
  respond({ uuid: "uuid", processed: false }, upload, { ...upload, source: "source.zip" });
  await submit("v0.3.0", "firefox", "", env, directory);
  expect(request.mock.calls[0][1].body.get("channel")).toBe("listed");
  const [url, options] = request.mock.calls[2];
  expect(url).toBe("https://addons.mozilla.org/api/v5/addons/addon/autonomi%40webex/versions/");
  expect(options.body.get("upload")).toBe("uuid");
  expect(options.body.get("source").name).toBe("autonomi-0.3.0-source.zip");
  expect(options.headers.Authorization).toMatch(/^JWT /u);
  expect(request).toHaveBeenCalledTimes(3);
});

it("does not submit invalid Firefox packages or silently accept missing source", async () => {
  packages();
  const upload = { uuid: "uuid", processed: true, valid: true, version: "0.3.0", channel: "listed" };
  respond({ ...upload, valid: false });
  await expect(submit("v0.3.0", "firefox", "", env, directory)).rejects.toThrow("validate");
  expect(request).toHaveBeenCalledTimes(1);
  respond(upload, { ...upload, source: null });
  await expect(submit("v0.3.0", "firefox", "", env, directory)).rejects.toThrow("dashboard");
});

it("only signs RCs unlisted and verifies the returned XPI", async () => {
  packages("0.3.1-rc.1");
  const version = { version: "0.3.1.1", channel: "unlisted" };
  const hash = "sha256:" + createHash("sha256").update("signed").digest("hex");
  respond({ ...version, uuid: "uuid", processed: true, valid: true },
    { ...version, id: 1, source: "source.zip", file: { status: "unreviewed" } },
    { file: { status: "public", url: "https://addons.mozilla.org/firefox/downloads/file/1/a.xpi", hash } });
  request.mockResolvedValueOnce(new Response("signed"));
  await submit("v0.3.1-rc.1", "rc", "", env, directory);
  expect(request.mock.calls[0][1].body.get("channel")).toBe("unlisted");
  expect(readFileSync(join(directory, "autonomi-0.3.1-rc.1-firefox.xpi"), "utf8")).toBe("signed");
});

it("submits both stores with the normal Chrome audience when explicitly selected", async () => {
  packages();
  const upload = { uuid: "uuid", processed: true, valid: true, version: "0.3.0", channel: "listed" };
  respond(
    { access_token: "oauth" },
    { id: chromeId, uploadState: "SUCCESS" },
    { item_id: chromeId, status: ["OK"] },
    upload,
    { ...upload, source: "source.zip" },
  );
  await submit("v0.3.0", "both", "default", env, directory);
  expect(new URL(request.mock.calls[2][0]).searchParams.get("publishTarget")).toBe("default");
  expect(request.mock.calls[3][1].body.get("channel")).toBe("listed");
  expect(request).toHaveBeenCalledTimes(5);
});

it("allows unsigned RC packages when the release environment has no signing credentials", async () => {
  packages("0.3.1-rc.2");
  await submit("v0.3.1-rc.2", "rc", "", {}, directory);
  expect(request).not.toHaveBeenCalled();
});
