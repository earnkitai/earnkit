/**
 * Brain v2.0: the reply budgets, as data. budget.test.ts measures every sample in samples.ts against this table and
 * fails the build when a reply or the tool list is over. Sizes are characters; a token is counted as 3.5 characters,
 * rounded up. No tokenizer is used.
 */
export const CHARS_PER_TOKEN = 3.5;
export const tokensOf = (text: string): number => Math.ceil(text.length / CHARS_PER_TOKEN);

/** `chars`: the most characters all the replies of the sample may hold together. `calls`: the most calls it may take. */
export type Budget = { chars: number; calls?: number };
export const BUDGETS = {
  /** The tool list and the server instructions at the brain address. */
  tool_list: { chars: 5250 },
  day: { chars: 3500 },
  setup_day: { chars: 4200 },
  report: { chars: 700 },
  steady_day: { chars: 5250, calls: 3 },
  nothing_due: { chars: 525, calls: 1 },
  record_read: { chars: 7000 },
  /** Brain v2.1: a day with ten suggested people, and the record with a list of 60. The budgets are v2.0's. */
  people_day: { chars: 3500 },
  people_record: { chars: 7000 },
  idea_to_first_payment: { chars: 28000, calls: 15 },
} as const satisfies Record<string, Budget>;
export type BudgetName = keyof typeof BUDGETS;

/** One line when the replies of a sample are over its budget, or null. Pure. */
export function overBudget(name: BudgetName, replies: readonly string[]): string | null {
  const budget: Budget = BUDGETS[name];
  const chars = replies.reduce((sum, r) => sum + r.length, 0);
  if (budget.calls !== undefined && replies.length > budget.calls) return `${name}: ${replies.length} calls, the budget is ${budget.calls}.`;
  return chars > budget.chars ? `${name}: ${chars} characters, the budget is ${budget.chars}.` : null;
}

/** The first copy rule a text breaks, or null. Pure. */
export function copyProblem(text: string): string | null {
  if (/[—–]/.test(text)) return 'a dash that is not a hyphen';
  if (/\p{Extended_Pictographic}/u.test(text)) return 'an emoji';
  const word = /\b(prevents|blocks)\b/i.exec(text);
  return word ? `the word ${word[1].toLowerCase()}` : null;
}
