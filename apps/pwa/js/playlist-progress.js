"use strict";
/* Kanalisto playlist-add progress — pure stage/timing decisions, no DOM.
   The TV downloads/parses/indexes; the phone polls onboarding status, so
   stages before the TV confirms ready are honest elapsed-time estimates
   labelled as such in the UI. Final success uses the real count. */
(function (global) {
  var STAGES = [
    { id: "connecting", label: "Sending link to TV", atSeconds: 0, percent: 8 },
    { id: "downloading", label: "TV downloading playlist", atSeconds: 5, percent: 35 },
    { id: "reading", label: "TV reading channels", atSeconds: 35, percent: 65 },
    { id: "sending", label: "TV preparing snapshot", atSeconds: 75, percent: 85 }
  ];
  /* Estimated percent never reaches 100 before the backend confirms. */
  var MAX_ESTIMATED_PERCENT = 92;

  function stageIndexForElapsed(elapsedSeconds) {
    var index = 0;
    for (var i = 0; i < STAGES.length; i++) {
      if (elapsedSeconds >= STAGES[i].atSeconds) index = i;
    }
    return index;
  }

  function reassuranceForElapsed(elapsedSeconds) {
    if (elapsedSeconds < 20) return "Large lists can take 1–2 minutes. Keep this page open.";
    if (elapsedSeconds < 60) return "Still working — large lists can take 1–2 minutes. Keep this page open.";
    if (elapsedSeconds < 120) return "Almost there for most lists — big lists can take up to 2 minutes.";
    return "Taking longer than usual — the provider may be slow. You can keep waiting or cancel and retry.";
  }

  function progressForElapsed(elapsedSeconds) {
    var elapsed = Math.max(0, Math.floor(elapsedSeconds || 0));
    var index = stageIndexForElapsed(elapsed);
    var stage = STAGES[index];
    var next = STAGES[index + 1];
    var percent = stage.percent;
    if (next) {
      var span = next.atSeconds - stage.atSeconds;
      var into = Math.min(elapsed - stage.atSeconds, span);
      percent = stage.percent + (next.percent - stage.percent) * (span ? into / span : 0);
    } else {
      /* Final estimated stage creeps toward the cap, never to 100. */
      percent = Math.min(MAX_ESTIMATED_PERCENT,
        stage.percent + Math.max(0, elapsed - stage.atSeconds) / 15);
    }
    return {
      stageIndex: index,
      stageId: stage.id,
      label: stage.label,
      percent: Math.min(MAX_ESTIMATED_PERCENT, Math.round(percent)),
      elapsedSeconds: elapsed,
      elapsedText: formatElapsed(elapsed),
      reassurance: reassuranceForElapsed(elapsed),
      estimated: true
    };
  }

  function formatElapsed(totalSeconds) {
    var s = Math.max(0, Math.floor(totalSeconds || 0));
    var m = Math.floor(s / 60);
    var rest = s % 60;
    return m + ":" + (rest < 10 ? "0" : "") + rest;
  }

  function successText(channelCount, elapsedSeconds) {
    return "Sent " + channelCount + " channels to your TV in " +
      formatElapsed(elapsedSeconds) + ". Your TV is loading them now.";
  }

  var api = {
    STAGES: STAGES,
    MAX_ESTIMATED_PERCENT: MAX_ESTIMATED_PERCENT,
    stageIndexForElapsed: stageIndexForElapsed,
    progressForElapsed: progressForElapsed,
    formatElapsed: formatElapsed,
    reassuranceForElapsed: reassuranceForElapsed,
    successText: successText
  };
  global.KanalistoPlaylistProgress = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
