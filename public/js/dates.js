// The instant a day picked in a date box starts on this computer's clock (the clock the screens show times in),
// as an ISO string for the server. '' for an empty or unreadable box. No imports, so it can be tested without a browser.
export function dayStart(day) {
  const d = new Date(`${day}T00:00:00`); // no zone suffix: read as local time
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
}
