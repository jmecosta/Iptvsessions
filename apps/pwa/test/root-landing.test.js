"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const landing=fs.readFileSync(path.join(__dirname,"../../../web/landing/index.html"),"utf8");
const server=fs.readFileSync(path.join(__dirname,"../../../backend/server.js"),"utf8");
test("root landing logged-out, app logged-in, login/buy CTAs",()=>{
  assert.match(server,/\{ prefix: '\/app', root: path\.join\(repoRoot, 'apps', 'pwa'\) \}/);
  assert.match(server,/\{ prefix: '\/', root: path\.join\(repoRoot, 'web', 'landing'\) \}/);
  assert.match(landing,/kanalisto_session/);
  assert.match(landing,/location\.replace\("\/app\/"\+location\.search\+location\.hash\)/);
  assert.match(landing,/href="\/app\/\?tab=account">Log in</);
  assert.match(landing,/href="\/app\/\?tab=pricing">Buy — €7\.99\/year</);
  assert.doesNotMatch(landing,/tester/i);
  // Twitch fragment: stashed before forward, playlist tab, retry banner
  assert.match(landing,/sessionStorage\.setItem\("kanalisto_twitch_callback",location\.hash\)/);
  assert.match(landing,/tab=playlist/);
  assert.match(landing,/Finishing Twitch sign-in/);
});

test("app mount root redirects to trailing slash, tabs survive dead shell JS",()=>{
  const svc=fs.readFileSync(path.join(__dirname,"../../../backend/src/services/static-file-service.js"),"utf8");
  assert.match(svc,/writeHead\(308, \{ Location: rootMount\.prefix \+ '\/' \+ query/);
  const html=fs.readFileSync(path.join(__dirname,"../index.html"),"utf8");
  assert.ok(html.includes("Tab fallback"),"nav bound before main script");
  assert.ok(html.indexOf("Tab fallback")<html.indexOf('<script src="js/config.js'),"fallback before shell JS");
  const sw=fs.readFileSync(path.join(__dirname,"../sw.js"),"utf8");
  assert.ok(!sw.includes("ignoreSearch"),"no stale JS under new HTML");
});
