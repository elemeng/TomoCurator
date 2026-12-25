import type { Frame } from "./types";

/** Parse mdoc DateTime (`DD-Mon-YYYY HH:MM:SS` or `DD-Mon-YY HH:MM:SS`) to epoch ms. */
export function parseMdocDateTime(dt: string): number {
  if (!dt) return 0;
  const months: Record<string, number> = {
    Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5,
    Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11,
  };
  let match = dt.match(/^(\d{2})-(\w{3})-(\d{4})\s+(\d{2}):(\d{2}):(\d{2})$/);
  if (match) {
    const [, dd, mon, yyyy, hh, mm, ss] = match;
    return new Date(
      parseInt(yyyy),
      months[mon],
      parseInt(dd),
      parseInt(hh),
      parseInt(mm),
      parseInt(ss),
    ).getTime();
  }
  match = dt.match(/^(\d{2})-(\w{3})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})$/);
  if (match) {
    const [, dd, mon, yy, hh, mm, ss] = match;
    const year = 2000 + parseInt(yy);
    return new Date(
      year,
      months[mon],
      parseInt(dd),
      parseInt(hh),
      parseInt(mm),
      parseInt(ss),
    ).getTime();
  }
  return 0;
}

/** Return frames sorted by tilt angle or acquisition time. */
export function sortFrames(
  frames: Frame[],
  sortBy: "angle" | "time",
): Frame[] {
  return [...frames].sort((a, b) => {
    if (sortBy === "angle") {
      return a.angle - b.angle;
    }
    return parseMdocDateTime(a.dateTime) - parseMdocDateTime(b.dateTime);
  });
}
