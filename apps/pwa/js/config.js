/* Kanalisto client config — single source for the baked-in backend URL.
   Users NEVER type an API URL. Served from the backend itself
   (https://kanalisto.onrender.com/) the API is same-origin; opened from
   anywhere else it falls back to the baked-in production backend. An
   advanced override may exist in Settings for development only. */
window.KANALISTO_CONFIG = {
  apiBaseDefault: (window.location.protocol === 'http:' || window.location.protocol === 'https:')
    ? window.location.origin
    : 'https://kanalisto.onrender.com',
  pairHelpText: 'Open Kanalisto on your phone → Remote → enter this code'
};
