"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const landing=fs.readFileSync(path.join(__dirname,"../../../web/landing/index.html"),"utf8");
const server=fs.readFileSync(path.join(__dirname,"../../../backend/server.js"),"utf8");
test("root landing logged-out, app logged-in, login/buy CTAs",()=>{
  assert.match(server,/\{ prefix: '\/app', root: path\.join\(repoRoot, 'apps', 'pwa'\) \}/);
  assert.match(server,/\{ prefix: '\/', root: path\.join\(repoRoot, 'web', 'landing'\) \}/);
  assert.match(landing,/kanalisto_session/);
  assert.match(landing,/location\.replace\("\/app"\+location\.search\+location\.hash\)/);
  assert.match(landing,/href="\/app\?tab=account">Log in</);
  assert.match(landing,/href="\/app\?tab=pricing">Buy — €7\.99\/year</);
  assert.doesNotMatch(landing,/tester/i);
  // Twitch fragment: stashed before forward, playlist tab, retry banner
  assert.match(landing,/sessionStorage\.setItem\("kanalisto_twitch_callback",location\.hash\)/);
  assert.match(landing,/tab=playlist/);
  assert.match(landing,/Finishing Twitch sign-in/);
});
