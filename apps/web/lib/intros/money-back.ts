/** Safe in the browser: the page of a founder whose money goes back uses it. */

/** Where the founder's money is once it goes back. delayed: something went wrong and we are on it, also after we mailed that it is on its way. */
export type MoneyBack = 'on_its_way' | 'delayed' | 'card' | 'another_way' | 'bank'
/** For the owner: why a refund waits for them. asked: the person was asked whether they met. */
export const refundWaits = (r: { refundWhy: string | null; personSays: string | null; asked: boolean }, person: string): string =>
  r.refundWhy !== 'not_met' ? 'Not their first refund.'
    : r.personSays === 'met' ? `${person} says they met.`
      : r.personSays === 'not_met' ? `${person} says so too. Not their first refund.`
        : r.asked ? `${person} didn’t answer. Not their first refund.`
          : `We couldn’t ask ${person}.`
/** What their page says about it. */
export const MONEY_BACK_SAYS: Record<MoneyBack, string> = {
  on_its_way: 'Your money is on its way back. Banks usually take 5 to 10 business days.',
  delayed: "Your refund is taking longer than usual. We're on it.",
  card: 'Your money went back to the card you paid with. Banks usually take 5 to 10 business days to show it.',
  another_way: 'We sent your money back another way, not to the card you paid with.',
  bank: 'Your bank gave you your money back.',
}
