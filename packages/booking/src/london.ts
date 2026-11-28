// UK wall-clock helpers. Bookings are made and driven in London time (GMT/BST),
// whatever time zone the server or the customer's browser is in.

const TZ = "Europe/London";

export interface LondonParts {
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM, 24 hour */
  time: string;
}

/** The London calendar date and time of an instant. */
export function londonParts(at: Date): LondonParts {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: TZ,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(at)
      .map((x) => [x.type, x.value]),
  );
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

/** Minutes London is ahead of UTC at an instant (0 in winter, 60 in summer). */
function londonOffsetMinutes(at: Date): number {
  const { date, time } = londonParts(at);
  const asUtc = Date.parse(`${date}T${time}:00Z`);
  return Math.round((asUtc - Math.floor(at.getTime() / 60000) * 60000) / 60000);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * The instant for a London date and time (as typed in the booking form), or null if invalid.
 * In the autumn overlap hour the first (BST) occurrence wins; a time in the skipped spring
 * hour resolves an hour later, which is what a clock would show.
 */
export function londonLocalToInstant(date: string, time: string): Date | null {
  if (!DATE_RE.test(date) || !TIME_RE.test(time)) return null;
  const naive = Date.parse(`${date}T${time}:00Z`);
  if (Number.isNaN(naive)) return null;
  // Reject dates the parser rolled over, such as 2026-02-31.
  if (new Date(naive).toISOString().slice(0, 10) !== date) return null;
  // Two passes settle the offset either side of a clock change.
  let guess = naive - londonOffsetMinutes(new Date(naive)) * 60000;
  guess = naive - londonOffsetMinutes(new Date(guess)) * 60000;
  return new Date(guess);
}

/** ISO 8601 with the London offset, e.g. 2026-07-01T09:30:00+01:00. */
export function londonIso(at: Date): string {
  const { date, time } = londonParts(at);
  const off = londonOffsetMinutes(at);
  const sign = off >= 0 ? "+" : "-";
  const hh = String(Math.floor(Math.abs(off) / 60)).padStart(2, "0");
  const mm = String(Math.abs(off) % 60).padStart(2, "0");
  return `${date}T${time}:00${sign}${hh}:${mm}`;
}

/** "Saturday 28 November 2026" */
export function formatLondonDate(at: Date): string {
  return at.toLocaleDateString("en-GB", {
    timeZone: TZ,
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

/** "Saturday 28 November 2026, 21:03" */
export function formatLondonDateTime(at: Date): string {
  return `${formatLondonDate(at)}, ${londonParts(at).time}`;
}
