"use strict";
/* Install-from-website controller (single responsibility: PWA install UX).
   Dependencies (window/document/navigator/elements) are injected so the
   logic is unit-testable without a browser. No credentials, tokens, or API
   data ever pass through here — only the public app URL is shared. */
(function (global) {
  function detectPlatform(userAgent) {
    var ua = String(userAgent || "");
    if (/web0s|webos|smarttv|smart-tv|tizen|hbbtv|netcast/i.test(ua)) return "tv";
    if (/iphone|ipad|ipod/i.test(ua)) return "ios";
    if (/android/i.test(ua)) return "android";
    return "desktop";
  }

  var INSTRUCTIONS = {
    android: "Android: tap Install above, or Chrome menu (⋮) → Install app / Add to Home screen.",
    ios: "iPhone/iPad: Safari Share button → Add to Home Screen. (Install only works in Safari.)",
    desktop: "Desktop: tap Install above, or the install icon in the Chrome/Edge address bar → Install Kanalisto.",
    tv: "TV browser: TVs generally can't install web apps. Bookmark this page / add it to the TV home screen instead, or install the native TV app via Developer Mode (see docs/INSTALL.md)."
  };

  function isStandalone(win, nav) {
    if (nav && nav.standalone) return true; // iOS home-screen app
    return !!(win && win.matchMedia && win.matchMedia("(display-mode: standalone)").matches);
  }

  function InstallPromptController(deps) {
    this.win = deps.window;
    this.doc = deps.document;
    this.nav = deps.navigator || {};
    this.els = deps.elements || {};
    this.deferredPrompt = null;
    this.installed = isStandalone(this.win, this.nav);
  }

  InstallPromptController.prototype.platform = function () {
    return detectPlatform(this.nav.userAgent);
  };

  InstallPromptController.prototype.render = function () {
    var els = this.els;
    if (els.card) els.card.classList.toggle("hidden", this.installed);
    if (els.instructions) els.instructions.textContent = INSTRUCTIONS[this.platform()];
    if (els.installBtn) {
      els.installBtn.disabled = false;
      els.installBtn.textContent = this.deferredPrompt ? "Install app" : "How to install";
    }
    if (els.status && this.installed) els.status.textContent = "Installed ✓";
  };

  InstallPromptController.prototype.init = function () {
    var self = this;
    this.win.addEventListener("beforeinstallprompt", function (event) {
      event.preventDefault(); // show our own Install button instead of mini-infobar
      self.deferredPrompt = event;
      self.render();
    });
    this.win.addEventListener("appinstalled", function () {
      self.installed = true;
      self.deferredPrompt = null;
      self.render();
      if (self.els.status) self.els.status.textContent = "Installed ✓ Open Kanalisto from your home screen.";
    });
    if (this.els.installBtn) this.els.installBtn.addEventListener("click", function () { self.install(); });
    if (this.els.shareBtn) this.els.shareBtn.addEventListener("click", function () { self.share(); });
    this.render();
    return this;
  };

  InstallPromptController.prototype.install = function () {
    var self = this;
    if (!this.deferredPrompt) {
      // No native prompt (iOS, TV, already dismissed, criteria unmet):
      // surface the platform instructions instead of failing silently.
      if (this.els.instructions) this.els.instructions.classList.remove("hidden");
      if (this.els.status) this.els.status.textContent = INSTRUCTIONS[this.platform()];
      return Promise.resolve("instructions");
    }
    var prompt = this.deferredPrompt;
    this.deferredPrompt = null;
    prompt.prompt();
    return Promise.resolve(prompt.userChoice).then(function (choice) {
      var outcome = (choice && choice.outcome) || "dismissed";
      if (self.els.status) {
        self.els.status.textContent = outcome === "accepted"
          ? "Installing…" : "Install dismissed — use the browser menu to install later.";
      }
      self.render();
      return outcome;
    });
  };

  InstallPromptController.prototype.share = function () {
    var url = this.win.location ? this.win.location.href : "";
    var self = this;
    var done = function (msg) { if (self.els.status) self.els.status.textContent = msg; };
    if (this.nav.share) {
      return this.nav.share({ title: "Kanalisto", text: "Install Kanalisto from the website:", url: url })
        .then(function () { done("Shared ✓"); return "shared"; })
        .catch(function () { return "cancelled"; });
    }
    if (this.nav.clipboard && this.nav.clipboard.writeText) {
      return this.nav.clipboard.writeText(url)
        .then(function () { done("Link copied — open it on your phone/TV to install."); return "copied"; })
        .catch(function () { done(url); return "shown"; });
    }
    done(url);
    return Promise.resolve("shown");
  };

  var api = {
    detectPlatform: detectPlatform,
    isStandalone: isStandalone,
    INSTRUCTIONS: INSTRUCTIONS,
    InstallPromptController: InstallPromptController
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.KanalistoInstall = api;

  // Browser boot (skipped under Node tests where document is absent).
  if (global.document && global.document.getElementById("installCard")) {
    var boot = function () {
      new InstallPromptController({
        window: global,
        document: global.document,
        navigator: global.navigator,
        elements: {
          card: global.document.getElementById("installCard"),
          installBtn: global.document.getElementById("installBtn"),
          shareBtn: global.document.getElementById("shareInstallBtn"),
          instructions: global.document.getElementById("installInstructions"),
          status: global.document.getElementById("installStatus")
        }
      }).init();
      if ("serviceWorker" in global.navigator) {
        global.addEventListener("load", function () {
          global.navigator.serviceWorker.register("sw.js").catch(function () {});
        });
      }
    };
    if (global.document.readyState === "loading") global.document.addEventListener("DOMContentLoaded", boot);
    else boot();
  }
})(typeof window !== "undefined" ? window : globalThis);
