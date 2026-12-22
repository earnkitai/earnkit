/** "$150", "$150.50", "$1,200": the one dollar formatter for pages, cards and share posts (cents in). */
export const money = (cents: number) => {
  const whole = cents % 100 === 0
  return `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`
}
