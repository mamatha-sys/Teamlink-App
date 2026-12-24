export const MAX_PAISE = 2_000_000_000; // the database column is a 32-bit integer: ₹2 crore
export const percentOf = (paise, bp) => Math.round((paise * bp) / 10_000);
export const rupees = (paise) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
