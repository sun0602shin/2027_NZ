// Local storage adapter. Existing local data is never replaced by cloud data.
(() => {
  const original = window.localStorage;
  let shared = null;
  window.lrStore = {
    getItem(k) { return shared ? (shared.get(k) ?? null) : original.getItem(k); },
    setItem(k, v) {
      if (shared) { shared.set(k, String(v)); window.LRCloud?.changed(); }
      else original.setItem(k, v);
    },
    removeItem(k) {
      if (shared) { shared.delete(k); window.LRCloud?.changed(); }
      else original.removeItem(k);
    },
    useShared() { shared = new Map(); },
    useLocal() { shared = null; },
    isShared() { return shared !== null; }
  };
})();
