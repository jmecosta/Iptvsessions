"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const progress = require("../js/playlist-progress.js");

const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");

test("stages advance by elapsed time with honest estimated percent", () => {
  assert.equal(progress.progressForElapsed(0).label, "Sending link to TV");
  assert.equal(progress.progressForElapsed(10).label, "TV downloading playlist");
  assert.equal(progress.progressForElapsed(40).label, "TV reading channels");
  assert.equal(progress.progressForElapsed(90).label, "TV preparing snapshot");
  for (const s of [0, 10, 40, 90, 300, 3600]) {
    const p = progress.progressForElapsed(s);
    assert.equal(p.estimated, true);
    assert.ok(p.percent <= progress.MAX_ESTIMATED_PERCENT, "never 100 before confirmation");
    assert.ok(p.percent < 100);
  }
  assert.ok(progress.progressForElapsed(90).percent > progress.progressForElapsed(10).percent);
});

test("elapsed timer and reassurance copy", () => {
  assert.equal(progress.formatElapsed(0), "0:00");
  assert.equal(progress.formatElapsed(65), "1:05");
  assert.equal(progress.formatElapsed(125), "2:05");
  assert.match(progress.progressForElapsed(5).reassurance, /1–2 minutes/);
  assert.match(progress.progressForElapsed(45).reassurance, /Still working/);
  assert.match(progress.progressForElapsed(180).reassurance, /cancel and retry/);
  assert.equal(progress.successText(12345, 67),
    "Sent 12345 channels to your TV in 1:07. Your TV is loading them now.");
});

test("PWA shows spinner, bar, stages, timer, cancel; success count", () => {
  for (const id of ["addProgress", "addSpinner", "addProgressLabel", "addProgressElapsed",
    "addProgressTrack", "addProgressFill", "addProgressStages", "addProgressNote", "cancelAddBtn"])
    assert.ok(html.includes(`id="${id}"`), id);
  assert.match(html, /class="spinner"/);
  assert.match(html, /@keyframes kanalistoSpin/);
  assert.match(html, /role="progressbar"/);
  for (const label of ["Sending link to TV", "TV downloading playlist", "TV reading channels", "TV preparing snapshot"])
    assert.ok(html.includes(label), label);
  assert.match(html, /Large lists can take 1–2 minutes\. Keep this page open\. Stages are estimated/);
  assert.match(html, /src="js\/playlist-progress\.js\?v=/);
  assert.match(html, /finishAddProgress\(channelsMeta\.length\)/);
});

test("cancel aborts the request and is never retried or shown as failure", () => {
  assert.match(html, /\$\("cancelAddBtn"\)\.onclick = \(\) => \{ if\(addAbort\) addAbort\.abort\(\); \}/);
  // TV does the heavy lifting: URL encrypted to TV, ciphertext relay,
  // phone polls onboarding. Backend never receives the playlist URL.
  assert.match(html, /mode: "tv-fetch", encryptedCredentials/);
  assert.match(html, /encryptForTv\(\s*await tvPublicKey\(deviceId\),\s*\{ playlistUrl: m3uUrl/);
  assert.match(html, /\/onboarding", \{ signal \}/);
  assert.doesNotMatch(html, /playlist\/fetch/);
  assert.doesNotMatch(html, /Server is waking up/);
  assert.match(html, /method !== "GET"/); // no retrying long POSTs
  assert.match(html, /if\(e && e\.name === "AbortError"\) throw e; \/\/ user cancelled: no retry/);
  assert.match(html, /opts\.signal && opts\.signal\.aborted/);
  assert.match(html, /Cancelled — stopped waiting/);
  // No download-fallback guide on cancel.
  const handler = html.slice(html.indexOf('$("addToTvBtn").onclick'));
  // Cancel is rethrown before any fallback guide is shown for it.
  assert.ok(handler.indexOf('if(fetchError.name === "AbortError") throw fetchError;') > -1);
  assert.ok(handler.indexOf('if(e.name === "AbortError")') <
    handler.indexOf('st.textContent = "Failed: "'));
});

test("build bumped and progress module in SW shell", () => {
  const build = html.match(/name="kanalisto-build" content="([^"]+)"/)[1];
  assert.equal(build, "2026.12.26.86");
  const sw = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  assert.ok(sw.includes(`BUILD_VERSION = "${build}"`));
  assert.ok(sw.includes('versioned("./js/playlist-progress.js")'));
  assert.ok(sw.includes('"/js/playlist-progress.js"'));
  const manifest = fs.readFileSync(path.join(root, "manifest.webmanifest"), "utf8");
  assert.ok(!manifest.includes("2026.12.25.39"));
  assert.ok(!html.includes("2026.12.25.39"));
});
