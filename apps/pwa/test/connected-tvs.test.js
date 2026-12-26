"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const pairing = require("../js/pairing-state.js");

const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
const remote = html.slice(html.indexOf('id="view-remote"'),
  html.indexOf('id="view-account"'));

const living = { deviceId: "living", deviceName: "Living Room TV",
  platform: "webos", status: "idle", onboardingStatus: "ready",
  hasPublicKey: true, lastSeenAt: "2026-12-26T10:00:00.000Z" };
const bedroom = { deviceId: "bedroom", deviceName: "Bedroom TV",
  platform: "tizen", status: "playing", onboardingStatus: "ready",
  hasPublicKey: true, lastSeenAt: "2026-12-26T12:00:00.000Z" };
const spare = { deviceId: "spare", deviceName: "Spare TV",
  platform: "webos", status: "stopped",
  onboardingStatus: "paired_waiting_playlist", hasPublicKey: false,
  lastSeenAt: null };

test("valid selected TV stays active; fallback only when stale/missing", () => {
  const devices = [living, bedroom, spare];
  // Bedroom is newer/playing, but the user's Living Room choice wins.
  assert.equal(pairing.bestDevice(devices).deviceId, "bedroom");
  assert.equal(pairing.chooseActiveDevice(devices, "living").deviceId, "living");
  assert.equal(pairing.chooseActiveDevice(devices, "gone").deviceId, "bedroom");
  assert.equal(pairing.chooseActiveDevice(devices, "").deviceId, "bedroom");
  assert.equal(pairing.chooseActiveDevice([], "living"), null);
});

test("connected TVs sort active first, then ready/recent", () => {
  assert.deepEqual(
    pairing.sortDevices([spare, bedroom, living], "living")
      .map((d) => d.deviceId),
    ["living", "bedroom", "spare"]);
  assert.equal(pairing.deviceStatusLabel(bedroom), "Playing");
  assert.equal(pairing.deviceStatusLabel(living), "Ready");
  assert.equal(pairing.deviceStatusLabel(spare), "Needs sources");
  assert.equal(pairing.platformLabel("webos"), "LG webOS");
  assert.equal(pairing.platformLabel("tizen"), "Samsung Tizen");
});

test("Remote lists connected TVs and selects the active TV", () => {
  for (const needle of [
    'id="connectedTvsCard"', "<h2>Connected TVs</h2>",
    'id="connectedTvList"', 'role="radiogroup"',
    'id="refreshTvsBtn"', 'id="connectedTvStatus"',
    "Choose the active TV. App, Sources, Customize and controls use it.",
    "data-select-tv", "aria-checked", "Use this TV", "Active",
    "async function refreshConnectedTvs",
    "async function selectConnectedTv",
    "async function activateTv",
    "chooseActiveDevice(",
    'apiCall("/devices/"+encodeURIComponent(deviceId))',
    "Active TV: ",
    'id="pairTitle"', "Add another TV", "Pair another TV",
    'id="customizeTitle"', 'id="remoteTitle"', 'id="sourceActiveTv"',
    "Kanalisto build 2026.12.26.84",
  ]) assert.ok(html.includes(needle), needle);
  assert.ok(remote.indexOf('id="connectedTvsCard"') <
    remote.indexOf('id="pairCard"'), "TV list before pairing");
  assert.ok(remote.indexOf('id="connectedTvsCard"') <
    remote.indexOf('id="customizeCard"'), "TV list before customize");
});

test("switching TVs retargets snapshot/customize and locks during sync", () => {
  for (const needle of [
    "customLoadedFor=\"\"; customSummary=null;",
    "snapshotFor!==paired.deviceId",
    "snapshotSyncDeviceId",
    "paired.deviceId!==snapshotSyncDeviceId",
    "customPrefsBaseline",
    "Discard unsaved Customize changes",
    "pairBusyCount>0 || customLoading || customSaving",
    "await tvPublicKey(deviceId)",
    'apiCall("/devices/" + deviceId + "/playlist"',
    'apiCall("/devices/"+deviceId+"/preferences"',
  ]) assert.ok(html.includes(needle), needle);
  // The old auto-override to the newest/ready TV must not return:
  // Customize/save/source flows preserve a valid user selection.
  assert.ok(!html.includes("best&&(!paired||best.deviceId!==paired.deviceId)"));
  assert.ok(!html.includes("if(best&&best.deviceId!==paired.deviceId)"));
});

test("unpair/revoke selects another connected TV", () => {
  for (const needle of [
    "async function revokeConnectedTv",
    "Other connected TVs stay paired",
    "const next=bestAccountDevice(connectedDevices)",
    "await activateTv(next,{announce:true})",
    'revokeConnectedTv(deviceId,{confirm:true})',
  ]) assert.ok(html.includes(needle), needle);
});
