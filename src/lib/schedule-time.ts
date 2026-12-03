export const scheduleLeadTimeMs = 120_000;

function validDate(year: number, month: number, day: number) {
  return year >= 1000 && month >= 1 && month <= 12 && day >= 1 &&
    day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function parseScheduledInstant(value: unknown) {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  if (!match || !validDate(Number(match[1]), Number(match[2]), Number(match[3]))) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

export function tomorrowLocalDate(now = new Date()) {
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  return localScheduleFields(tomorrow).date;
}

export function localScheduleFields(instant: Date) {
  const pad = (number: number) => String(number).padStart(2, "0");
  return {
    date: `${instant.getFullYear()}-${pad(instant.getMonth() + 1)}-${pad(instant.getDate())}`,
    time: `${pad(instant.getHours())}:${pad(instant.getMinutes())}`,
  };
}

export function scheduleFromLocalTime(date: string, time: string, now = Date.now()) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)$/.exec(`${date}T${time}`);
  if (!match) throw new Error("Choose a valid date and time.");
  const [, year, month, day, hour, minute] = match.map(Number);
  if (!validDate(year, month, day)) throw new Error("Choose a valid date.");
  const chosen = new Date(year, month - 1, day, hour, minute);
  if (chosen.getHours() !== hour || chosen.getMinutes() !== minute || chosen.getDate() !== day) {
    throw new Error("That local time does not exist because the clocks change. Choose a different time.");
  }
  const wallTime = Date.UTC(year, month - 1, day, hour, minute);
  for (const offsetDay of [-1, 1]) {
    const nearby = new Date(chosen.getTime() + offsetDay * 86_400_000);
    const alternate = new Date(wallTime + nearby.getTimezoneOffset() * 60_000);
    if (alternate.getTime() !== chosen.getTime() && alternate.getFullYear() === year &&
        alternate.getMonth() === month - 1 && alternate.getDate() === day &&
        alternate.getHours() === hour && alternate.getMinutes() === minute) {
      throw new Error("That local time occurs twice because the clocks change. Choose a time outside the repeated hour.");
    }
  }
  if (chosen.getTime() < now + scheduleLeadTimeMs) throw new Error("Scheduled time must be at least 2 minutes in the future.");
  return chosen.toISOString();
}

export function formatScheduledTime(value: string) {
  return new Date(value).toLocaleString(undefined, {
    year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
  });
}
