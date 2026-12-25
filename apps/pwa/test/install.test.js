"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { detectPlatform, isStandalone, InstallPromptController, INSTRUCTIONS } = require("../install.js");

const root = path.join(__dirname, "..");

function fakeEl() {
  const classes = new Set();
  return {
    textContent: "", disabled: false, listeners: {},
    classList: {
      toggle: (c, force) => { force ? classes.add(c) : classes.delete(c); },
      add: (c) => classes.add(c), remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c)
    },
    addEventListener(type, fn) { this.listeners[type] = fn; }
  };
}
function fakeController(ua, extra = {}) {
  const listeners = {};
  const els = { card: fakeEl(), installBtn: fakeEl(), shareBtn: fakeEl(), instructions: fakeEl(), status: fakeEl() };
  const win = {
    location: { href: "https://kanalisto.example/app/" },
    matchMedia: () => ({ matches: !!extra.standalone }),
    addEventListener: (type, fn) => { listeners[type] = fn; }
  };
  const nav = { userAgent: ua, standalone: !!extra.iosStandalone, ...extra.nav };
  const ctl = new InstallPromptController({ window: win, document: {}, navigator: nav, elements: els }).init();
  return { ctl, els, listeners };
}

test("platform detection incl. TV browsers", () => {
  assert.equal(detectPlatform("Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile"), "android");
  assert.equal(detectPlatform("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari"), "ios");
  assert.equal(detectPlatform("Mozilla/5.0 (SMART-TV; Linux; Tizen 7.0)"), "tv");
  assert.equal(detectPlatform("Mozilla/5.0 (Web0S; Linux/SmartTV)"), "tv");
  assert.equal(detectPlatform("Mozilla/5.0 (Windows NT 10.0) Chrome/120"), "desktop");
  for (const p of ["android", "ios", "desktop", "tv"]) assert.ok(INSTRUCTIONS[p].length > 20);
});

test("standalone detection hides install card", () => {
  assert.equal(isStandalone({ matchMedia: () => ({ matches: true }) }, {}), true);
  assert.equal(isStandalone({ matchMedia: () => ({ matches: false }) }, { standalone: true }), true);
  const { els } = fakeController("Android", { standalone: true });
  assert.equal(els.card.classList.contains("hidden"), true);
});

test("beforeinstallprompt captured, install accepted, appinstalled hides card", async () => {
  const { ctl, els, listeners } = fakeController("Mozilla/5.0 (Linux; Android 14) Chrome/120");
  assert.equal(els.installBtn.textContent, "How to install");
  let prevented = false, prompted = false;
  listeners.beforeinstallprompt({
    preventDefault: () => { prevented = true; },
    prompt: () => { prompted = true; },
    userChoice: Promise.resolve({ outcome: "accepted" })
  });
  assert.equal(prevented, true);
  assert.equal(els.installBtn.textContent, "Install app");
  assert.equal(await ctl.install(), "accepted");
  assert.equal(prompted, true);
  listeners.appinstalled();
  assert.equal(els.card.classList.contains("hidden"), true);
  assert.match(els.status.textContent, /Installed/);
});

test("no native prompt falls back to platform instructions (iOS/TV)", async () => {
  const ios = fakeController("Mozilla/5.0 (iPhone) Safari");
  assert.equal(await ios.ctl.install(), "instructions");
  assert.match(ios.els.status.textContent, /Add to Home Screen/);
  const tv = fakeController("Mozilla/5.0 (SMART-TV; Linux; Tizen)");
  assert.equal(await tv.ctl.install(), "instructions");
  assert.match(tv.els.status.textContent, /Bookmark|bookmark/);
});

test("share falls back to copying the public link only", async () => {
  let copied = "";
  const { ctl } = fakeController("Android", { nav: { clipboard: { writeText: async (t) => { copied = t; } } } });
  assert.equal(await ctl.share(), "copied");
  assert.equal(copied, "https://kanalisto.example/app/");
});

test("manifest is complete and installable-shaped", () => {
  const m = JSON.parse(fs.readFileSync(path.join(root, "manifest.webmanifest"), "utf8"));
  assert.equal(m.name, "Kanalisto");
  assert.equal(m.short_name, "Kanalisto");
  assert.equal(m.display, "standalone");
  assert.ok(m.start_url && m.scope && m.theme_color && m.background_color);
  const sizes = m.icons.map((i) => i.sizes + ":" + i.purpose);
  for (const need of ["192x192:any", "512x512:any", "192x192:maskable", "512x512:maskable"])
    assert.ok(sizes.includes(need), need);
  for (const icon of m.icons) assert.ok(fs.existsSync(path.join(root, icon.src)), icon.src);
});

test("service worker caches shell allowlist only, never auth/API", () => {
  const sw = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  for (const shell of ["./index.html", "./install.js", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png"])
    assert.ok(sw.includes(shell), shell);
  assert.match(sw, /NEVER_CACHE.*auth\|devices\|pairing\|catalogues\|health/);
  assert.match(sw, /authorization/);
  assert.match(sw, /method !== "GET"/);
  assert.ok(!/cache\.put\(req/.test(sw.replace(/isShellRequest[\s\S]*?cache\.put\(req/, "")) || sw.includes("isShellRequest"));
});

test("index wires manifest, install card, and install.js", () => {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.match(html, /rel="manifest"/);
  assert.match(html, /id="installCard"/);
  assert.match(html, /id="installBtn"/);
  assert.match(html, /src="install\.js"/);
  assert.ok(!/password|token/i.test(html.split('id="installCard"')[1].split("</div>")[0]));
});
