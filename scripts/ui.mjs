// Exercise the built UI in Chromium with a manifest that needs no network reads.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createManifest } from "@withautonomi/ant-browser-sdk";
import { dist } from "./build.mjs";
import { launchWithExtension } from "./chrome.mjs";

const wasm = await readFile(join(dist, "wasm/ant_core_bg.wasm"));
const { link } = await createManifest({
  name: "Photos",
  entries: Array.from({ length: 101 }, (_, index) => ({
    kind: "public",
    path: `photos/image ${String(index).padStart(3, "0")}.jpg`,
    address: "a".repeat(64),
    size: 1024,
  })),
}, { wasm });

const profile = await mkdtemp(join(tmpdir(), "ant-ui-"));
try {
  const { context, origin } = await launchWithExtension(profile, dist, { headless: true });
  try {
    context.setDefaultTimeout(10_000);
    const popup = await context.newPage();
    await popup.setViewportSize({ width: 376, height: 600 });
    await popup.goto(`${origin}/popup.html`);
    await popup.waitForSelector("#stay-connected:checked");
    assert.ok(await popup.evaluate(() => document.body.offsetHeight <= innerHeight));
    await popup.fill("#max-size", "");
    await popup.press("#max-size", "Tab");
    assert.equal(await popup.getAttribute("#max-size", "aria-invalid"), "true");
    await popup.fill("#max-size", "512");
    await popup.click("#page-resources");
    await popup.waitForFunction(async () => {
      const { settings } = await chrome.storage.local.get("settings");
      return settings?.maxPageResourceBytes === 512 * 1024 * 1024 && !settings.pageResources;
    });
    assert.ok(await popup.isDisabled("#max-size"));

    await popup.click("#website-scripts summary");
    await popup.fill("#site-domain", "http://example.org");
    await popup.press("#site-domain", "Enter");
    await popup.waitForSelector('#site-domain[aria-invalid="true"]');
    await popup.fill("#site-domain", "Sites.Example.org");
    await popup.click("#site-scripts");
    await popup.waitForSelector("#site-auto-open:disabled");
    await popup.click("details:last-child summary");
    await popup.fill("#bootstrap", "unfinished");
    await popup.click("#website-scripts summary");
    assert.equal(await popup.inputValue("#site-domain"), "Sites.Example.org");
    await popup.press("#site-domain", "Enter");
    await popup.waitForSelector('#domain-feedback:text("Saved")');
    assert.equal(await popup.inputValue("#site-domain"), "sites.example.org");
    assert.equal(await popup.inputValue("#bootstrap"), "unfinished");

    await popup.click("details:last-child summary");
    await popup.fill("#bootstrap", "");
    await popup.press("#bootstrap", "Enter");
    await popup.waitForSelector('#network-feedback:text("Saved")');

    const viewer = await context.newPage();
    await viewer.goto(`${origin}/viewer.html`);
    const source = viewer.getByRole("link", { name: "Source code" });
    assert.equal(await source.getAttribute("href"), "https://github.com/WithAutonomi/ant-webex");
    await viewer.getByRole("link", { name: "Open example gallery" }).click();
    await viewer.waitForSelector(".photo-frame img");
    assert.equal(await viewer.locator("[data-ant-state]").count(), 0);
    assert.ok(await viewer.isVisible(".install-notice"));
    await viewer.goBack();
    await viewer.waitForSelector("#welcome");
    console.log("Viewer links and example gallery with page loading disabled passed.");

    await viewer.goto(`${origin}/viewer.html#${link.replace("ant://manifest/", "ant://")}`);
    await viewer.waitForSelector("#more-files");
    await viewer.setViewportSize({ width: 335, height: 700 });
    assert.ok(await viewer.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const files = viewer.locator(".file-link");
    assert.equal(await files.count(), 100);
    await viewer.fill("#file-filter", "no matches");
    assert.equal(await files.count(), 0);
    assert.ok(await viewer.isHidden("#more-files"));
    await viewer.fill("#file-filter", "PHOTOS/image 100");
    assert.equal(await files.count(), 1);
    const download = new URL(await viewer.locator(".file-download").evaluate((anchor) => anchor.href));
    assert.equal(download.searchParams.get("entry"), "photos/image 100.jpg");
    assert.equal(download.searchParams.get("download"), "1");
    await viewer.press("#file-filter", "Escape");
    await viewer.click("#more-files");
    assert.equal(await files.count(), 101);
    assert.ok(await viewer.isHidden("#more-files"));
    console.log("Popup settings and manifest controls passed.");

    await popup.click("#page-resources");
    await popup.waitForFunction(async () => (await chrome.storage.local.get("settings")).settings.pageResources);
    await checkVideoPlayers(context, popup);
  } finally {
    await context.close();
  }
} finally {
  await rm(profile, { recursive: true, force: true });
}

async function checkVideoPlayers(context, popup) {
  const page = await context.newPage();
  const first = "a".repeat(64);
  const second = "b".repeat(64);
  const fixture = "http://127.0.0.1/video";
  await page.route(fixture, (route) => route.fulfill({
    contentType: "text/html",
    body: `<main><video controls preload="none" style="display:inline-block !important" src="ant://${first}"></video></main>`,
  }));
  await page.goto(fixture);
  const video = page.locator("video");
  const player = page.locator("iframe[data-ant-player]");
  async function expectPlayer(address) {
    // Test the actual stream in the frame. The fragment alone can change
    // without the player's video ever switching files.
    await player.contentFrame().locator(`video[src="/ant/${address}"]`).waitFor({ state: "attached" });
    assert.ok(await player.isVisible());
    assert.ok(await video.isHidden());
  }
  async function expectRestored() {
    await player.waitFor({ state: "detached" });
    assert.equal(await video.evaluate((v) => v.style.display), "inline-block");
    assert.equal(await video.evaluate((v) => v.style.getPropertyPriority("display")), "important");
    assert.equal(await video.getAttribute("data-ant-state"), null);
  }

  await expectPlayer(first);
  await video.evaluate((v, address) => v.setAttribute("src", "ant://" + address), second);
  await expectPlayer(second);
  await video.evaluate((v) => v.removeAttribute("src"));
  await expectRestored();
  await video.evaluate((v, address) => {
    const source = document.createElement("source");
    source.src = "ant://" + address;
    v.append(source);
  }, first);
  await expectPlayer(first);
  await video.locator("source").evaluate((s, address) => s.setAttribute("src", "ant://" + address), second);
  await expectPlayer(second);
  await video.evaluate((v) => document.body.append(v));
  await expectPlayer(second);
  await video.locator("source").evaluate((s) => s.remove());
  await expectRestored();
  await video.evaluate((v, address) => v.setAttribute("data-ant-src", "autonomi://" + address), second);
  await expectPlayer(second);
  await popup.click("#page-resources");
  await expectRestored();
  await popup.click("#page-resources");
  await expectPlayer(second);
  await video.evaluate((v) => v.removeAttribute("data-ant-src"));
  await expectRestored();
  await page.close();
  console.log("Video source changes, player cleanup and page loading settings passed.");
}
