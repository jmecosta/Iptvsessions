/* Kanalisto client config — single source for the baked-in backend URL.
   Users NEVER type an API URL. TODO(owner): click Render Blueprint deploy
   once (docs/DEPLOY-RENDER.md) to make this URL live; until then apps show
   a friendly "connecting / waking server" retry state. An advanced override
   may exist in Settings for development only. */
window.KANALISTO_CONFIG = {
  apiBaseDefault: 'https://kanalisto.onrender.com',
  pairHelpText: 'Open Kanalisto on your phone → Remote → enter this code'
};
