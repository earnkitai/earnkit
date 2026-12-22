/** "$150", "$150.5", "$1,200": the one dollar formatter for pages, cards and share posts (cents in). */
export const money = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
