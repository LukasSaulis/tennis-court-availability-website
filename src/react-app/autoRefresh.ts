const MAX_OFFSET_MS = 60_000;

export function startAutoRefresh(
  select: HTMLSelectElement,
  readVenueIds: () => string[],
  refresh: (venueIds: string[]) => void
) {
  let intervalMs = 0;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;

  function scheduleNext() {
    const offsetMs = Math.round((Math.random() * 2 - 1) * MAX_OFFSET_MS);
    refreshTimer = setTimeout(() => {
      if (syncInterval()) return;
      scheduleNext();
      refresh(readVenueIds());
    }, intervalMs + offsetMs);
  }

  function syncInterval() {
    const selectedMs = Number(select.value);
    if (selectedMs === intervalMs) return false;

    clearTimeout(refreshTimer);
    intervalMs = selectedMs;
    if (intervalMs > 0) scheduleNext();
    return true;
  }

  syncInterval();
  select.addEventListener("change", syncInterval);

  return () => {
    select.removeEventListener("change", syncInterval);
    clearTimeout(refreshTimer);
  };
}
