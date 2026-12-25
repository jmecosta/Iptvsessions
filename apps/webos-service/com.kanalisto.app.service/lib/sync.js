'use strict';
/* Backend metadata sync from the TV service (single responsibility).
   Sends ONLY channel metadata + path templates + providerHash.
   Never credentials, provider hostname, playlist URL, or video.
   Retries while the free-tier backend wakes from sleep. */
var http = require('http');
var https = require('https');
var parseUrl = require('./fetcher').parseUrl;

function postJson(url, token, payload) {
  return new Promise(function (resolve, reject) {
    var u = parseUrl(url);
    if (!u) return reject(new Error('Bad backend URL'));
    var body = JSON.stringify(payload);
    var transport = u.protocol === 'https:' ? https : http;
    var req = transport.request({
      protocol: u.protocol,
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.path,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        Authorization: 'Bearer ' + token,
        Connection: 'close'
      }
    }, function (res) {
      var chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        var text = Buffer.concat(chunks).toString('utf8');
        var data = {};
        try { data = JSON.parse(text); } catch (e) { /* non-JSON */ }
        if (res.statusCode >= 200 && res.statusCode < 300) return resolve(data);
        var err = new Error(data.error || ('Backend HTTP ' + res.statusCode));
        err.status = res.statusCode;
        reject(err);
      });
    });
    req.setTimeout(60000, function () {
      req.destroy();
      reject(new Error('Backend sync timed out'));
    });
    req.on('error', reject);
    req.end(body);
  });
}

function sleep(ms) {
  return new Promise(function (r) { setTimeout(r, ms); });
}

/* Catalogue metadata can be several MB for 60k channels; the backend
   accepts up to 25 MB. Wake-retry: free tier sleep returns 502/503 or
   connection resets for up to ~a minute. */
function syncCatalogue(apiBase, deviceId, deviceToken, name, providerHash, channels, onProgress) {
  var url = String(apiBase || '').replace(/\/$/, '') +
    '/devices/' + encodeURIComponent(deviceId) + '/catalogue';
  var payload = { name: name || 'My playlist', providerHash: providerHash, channels: channels };
  var attempt = function (i) {
    if (onProgress) onProgress(i);
    return postJson(url, deviceToken, payload).catch(function (err) {
      var wake = !err.status || err.status === 502 || err.status === 503 || err.status === 504;
      if (wake && i < 8) return sleep(Math.min(3000 + i * 2500, 12000)).then(function () {
        return attempt(i + 1);
      });
      throw err;
    });
  };
  return attempt(0);
}

module.exports = { syncCatalogue: syncCatalogue, postJson: postJson };
