/** Safe in the browser: the page of a founder whose money goes back uses it. */

/** Where the founder's money is once it goes back. delayed: something went wrong and we are on it, also after we mailed that it is on its way. */
export type MoneyBack = 'on_its_way' | 'delayed' | 'card' | 'another_way' | 'bank'
/** What their page says about it. */
export const MONEY_BACK_SAYS: Record<MoneyBack, string> = {
  on_its_way: 'Your money is on its way back. Banks usually take 5 to 10 business days.',
  delayed: "Your refund is taking longer than usual. We're on it.",
  card: 'Your money went back to the card you paid with. Banks usually take 5 to 10 business days to show it.',
  another_way: 'We sent your money back another way, not to the card you paid with.',
  bank: 'Your bank gave you your money back.',
}
