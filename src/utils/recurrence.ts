export type RecurrenceFrequency = "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";

const DAY_MS = 86_400_000;

function daysInMonthUtc(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

function addDaysUtc(date: Date, days: number): Date {
  const result = new Date(date.getTime());
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

function addMonthsAnchored(anchor: Date, months: number): Date {
  const totalMonths = anchor.getUTCMonth() + months;
  const targetYear = anchor.getUTCFullYear() + Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12;
  const targetDay = Math.min(
    anchor.getUTCDate(),
    daysInMonthUtc(targetYear, targetMonth)
  );

  return new Date(
    Date.UTC(
      targetYear,
      targetMonth,
      targetDay,
      anchor.getUTCHours(),
      anchor.getUTCMinutes(),
      anchor.getUTCSeconds(),
      anchor.getUTCMilliseconds()
    )
  );
}

export function computeOccurrence(
  anchor: Date,
  frequency: RecurrenceFrequency,
  index: number
): Date {
  if (!Number.isInteger(index) || index < 0) {
    throw new Error("Occurrence index must be a non-negative integer.");
  }

  switch (frequency) {
    case "DAILY":
      return addDaysUtc(anchor, index);
    case "WEEKLY":
      return addDaysUtc(anchor, index * 7);
    case "MONTHLY":
      return addMonthsAnchored(anchor, index);
    case "YEARLY":
      return addMonthsAnchored(anchor, index * 12);
    default:
      throw new Error("Unsupported recurrence frequency.");
  }
}

function estimateIndex(
  anchor: Date,
  frequency: RecurrenceFrequency,
  threshold: Date
): number {
  if (threshold.getTime() <= anchor.getTime()) {
    return 0;
  }

  switch (frequency) {
    case "DAILY":
      return Math.floor((threshold.getTime() - anchor.getTime()) / DAY_MS);
    case "WEEKLY":
      return Math.floor(
        (threshold.getTime() - anchor.getTime()) / (7 * DAY_MS)
      );
    case "MONTHLY": {
      const monthDiff =
        (threshold.getUTCFullYear() - anchor.getUTCFullYear()) * 12 +
        (threshold.getUTCMonth() - anchor.getUTCMonth());
      return Math.max(0, monthDiff);
    }
    case "YEARLY":
      return Math.max(
        0,
        threshold.getUTCFullYear() - anchor.getUTCFullYear()
      );
    default:
      return 0;
  }
}

export function firstOccurrenceOnOrAfter(
  anchor: Date,
  frequency: RecurrenceFrequency,
  threshold: Date
): Date {
  let index = estimateIndex(anchor, frequency, threshold);

  let guard = 0;
  while (
    index > 0 &&
    computeOccurrence(anchor, frequency, index - 1).getTime() >=
      threshold.getTime()
  ) {
    index -= 1;
    if (++guard > 1_000) {
      break;
    }
  }

  guard = 0;
  while (
    computeOccurrence(anchor, frequency, index).getTime() < threshold.getTime()
  ) {
    index += 1;
    if (++guard > 100_000) {
      throw new Error("Unable to calculate the next occurrence.");
    }
  }

  return computeOccurrence(anchor, frequency, index);
}
