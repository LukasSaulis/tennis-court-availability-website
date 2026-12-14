const CHECK_INTERVAL_MS = 5_000;
const MAX_OFFSET_MS = 60_000;

export function startAutoRefresh(
  select: HTMLSelectElement,
  readVenueIds: () => string[],
  refresh: (venueIds: string[]) => void
) {
  let intervalMs = 0;
  let venueIds: string[] = [];
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;

  function scheduleNext() {
    const offsetMs = Math.round((Math.random() * 2 - 1) * MAX_OFFSET_MS);
    refreshTimer = setTimeout(() => {
      // Include edits made since the last check, even just before the deadline.
      const intervalChanged = syncSettings();
      if (intervalChanged) return;
      scheduleNext();
      refresh(venueIds);
    }, intervalMs + offsetMs);
  }

  function syncSettings() {
    venueIds = readVenueIds();
    const selectedMs = Number(select.value);
    if (selectedMs === intervalMs) return false;

    clearTimeout(refreshTimer);
    intervalMs = selectedMs;
    if (intervalMs > 0) scheduleNext();
    return true;
  }

  syncSettings();
  select.addEventListener("change", syncSettings);
  const checkTimer = setInterval(syncSettings, CHECK_INTERVAL_MS);

  return () => {
    select.removeEventListener("change", syncSettings);
    clearInterval(checkTimer);
    clearTimeout(refreshTimer);
  };
}
