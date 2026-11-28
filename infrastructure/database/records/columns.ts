import { p } from '@mikro-orm/postgresql';

const moneyPrecision = 20;
const moneyScale = 2;
const currencyCodeLength = 3;
const sha256HexadecimalLength = 64;

export function moneyAmountColumn() {
  return p.decimal('string').precision(moneyPrecision).scale(moneyScale);
}

export function currencyColumn() {
  return p.character().length(currencyCodeLength);
}

export function sha256Column() {
  return p.character().length(sha256HexadecimalLength);
}
