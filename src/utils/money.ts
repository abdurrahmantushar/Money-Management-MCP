import { Prisma } from "../generated/prisma/client.js";

/**
 * Monetary inputs are accepted as decimal strings so that no JavaScript
 * floating-point value ever participates in money handling.
 *
 * DECIMAL(15, 2) allows up to 13 integer digits and 2 decimal digits.
 */
export const MAX_MONEY = new Prisma.Decimal("9999999999999.99");
const MONEY_PATTERN = /^\d+(\.\d{1,2})?$/;

export function isValidMoneyString(value: string): boolean {
  if (!MONEY_PATTERN.test(value)) {
    return false;
  }

  const decimal = new Prisma.Decimal(value);
  return decimal.gt(0) && decimal.lte(MAX_MONEY);
}

export function toMoney(value: string): Prisma.Decimal {
  return new Prisma.Decimal(value);
}

export function formatMoney(
  value: Prisma.Decimal | string | number
): string {
  return new Prisma.Decimal(value).toFixed(2);
}

export function sumMoney(values: Prisma.Decimal[]): Prisma.Decimal {
  return values.reduce(
    (total, value) => total.plus(value),
    new Prisma.Decimal(0)
  );
}
