export const MAX_PAISE = 2_000_000_000; // the database column is a 32-bit integer: ₹2 crore
export const percentOf = (paise, bp) => Math.round((paise * bp) / 10_000);
export const rupees = (paise) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
// a x b / c in whole paise. BigInt, because two amounts multiplied do not fit a normal number.
export const partOf = (a, b, c) => Number((BigInt(a) * BigInt(b)) / BigInt(c));
export const partOfUp = (a, b, c) => Number((BigInt(a) * BigInt(b) + BigInt(c) - 1n) / BigInt(c));
export const shareOf = (paise, bp) => Math.floor((paise * bp) / 10_000); // never above rate x money collected

// Splits one collected fee between the people who earned it. Above the limit, everyone
// is reduced in proportion, and amounts are worked out from the pool so nothing is lost to rounding.
export function splitShares(net, rates, capBp) {
  const total = rates.reduce((a, b) => a + b, 0);
  if (total <= capBp) return rates.map((bp) => shareOf(net, bp));
  const pool = shareOf(net, capBp);
  let left = pool;
  return rates.map((bp, i) => {
    const part = i === rates.length - 1 ? left : Math.round((pool * bp) / total);
    left -= part;
    return part;
  });
}
