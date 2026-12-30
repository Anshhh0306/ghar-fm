const storageKey = "ghar-played";
const limit = 600;

function saved() {
  try {
    const ids = JSON.parse(localStorage.getItem(storageKey));
    if (Array.isArray(ids)) return ids.slice(-limit);
  } catch { /* Listening still works with storage disabled. */ }
  return [];
}

// Message ids are unique across families. Never persist the link key.
export class ListeningHistory {
  ids = new Set(saved());

  hasNew(station) {
    return station.messages.some(m => !this.ids.has(m.id));
  }

  remember(id) {
    if (this.ids.has(id)) return false;
    const ids = [...new Set([...this.ids, ...saved(), id])].slice(-limit);
    this.ids = new Set(ids);
    try { localStorage.setItem(storageKey, JSON.stringify(ids)); } catch { /* In memory only. */ }
    return true;
  }
}
