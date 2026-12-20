export const LONDON_TIME_ZONE = "Europe/London";

const london = new Intl.DateTimeFormat("en-GB", {
  timeZone: LONDON_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export function londonTime(ms: number) {
  const parts = Object.fromEntries(london.formatToParts(ms).map(p => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

export function getTodayISOInLondon() {
  return londonTime(Date.now()).date;
}

export function addDaysToISO(date: string, days: number) {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const dayLabel = new Intl.DateTimeFormat("en-GB", {
  weekday: "short", day: "2-digit", month: "short", timeZone: LONDON_TIME_ZONE,
});

export function calendarDays(today: string, count: number, offset = 0) {
  return Array.from({ length: count }, (_, i) => {
    const date = addDaysToISO(today, offset + i);
    return { date, label: dayLabel.format(new Date(date + "T12:00:00Z")).replace(",", "") };
  });
}
