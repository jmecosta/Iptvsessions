'use strict';
/* Android/browser back-button navigation for the PWA.
   History stack: root App tab -> other tab -> sheet/modal on that tab.
   Back therefore closes a sheet first, then returns to App, and only
   exits the app from the root App entry. Pure controller with injected
   history + apply callback so it is unit-testable without a DOM. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.KanalistoHistory = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const TABS = ['app', 'playlist', 'remote', 'account', 'admin', 'pricing'];
  function cleanTab(tab) { return TABS.includes(tab) ? tab : 'app'; }
  function state(tab, sheet) {
    return { kanalisto: { tab: cleanTab(tab), sheet: sheet || null } };
  }
  function read(raw) {
    const s = raw && raw.kanalisto;
    return s ? { tab: cleanTab(s.tab), sheet: s.sheet || null } : null;
  }
  function create({ history, apply, isSheetLocked }) {
    let current = { tab: 'app', sheet: null };
    let started = false;
    function emit() { apply({ ...current }); }
    return {
      current: () => ({ ...current }),
      init(tab, url) {
        const wanted = cleanTab(tab);
        current = { tab: 'app', sheet: null };
        /* Preserve the real URL: replaceState(state,'') resolves to
           the current URL minus fragment, which stripped the Twitch
           OAuth token fragment before the callback handler (defined
           later in the page) could read it. */
        history.replaceState(state('app'), '', url || undefined);
        started = true;
        if (wanted !== 'app') {
          current = { tab: wanted, sheet: null };
          history.pushState(state(wanted), '');
        }
        emit();
      },
      goTab(tab) {
        const next = cleanTab(tab);
        if (!started) { current = { tab: next, sheet: null }; emit(); return; }
        if (current.tab === next && !current.sheet) { emit(); return; }
        current = { tab: next, sheet: null };
        history.pushState(state(next), '');
        emit();
      },
      openSheet(sheet) {
        if (!sheet || current.sheet === sheet) { emit(); return; }
        current = { tab: current.tab, sheet };
        if (started) history.pushState(state(current.tab, sheet), '');
        emit();
      },
      closeSheet(sheet) {
        if (current.sheet !== sheet) { emit(); return; }
        if (started) history.back(); // popstate applies the tab entry
        else { current = { tab: current.tab, sheet: null }; emit(); }
      },
      handlePop(raw) {
        const next = read(raw);
        // Locked sheet (mandatory 2FA): back must not close it or exit.
        if (current.sheet && isSheetLocked && isSheetLocked(current.sheet) &&
            (!next || next.sheet !== current.sheet)) {
          history.pushState(state(current.tab, current.sheet), '');
          emit();
          return;
        }
        current = next || { tab: 'app', sheet: null };
        emit();
      },
    };
  }
  return { create, state, read, TABS };
});
