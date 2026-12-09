/**
 * Brain v2.0: the registry of real replies the budget and copy tests measure. Each entry makes the reply texts of one
 * budget by running the real code against the test database: one text per call. A task that adds a reply adds its
 * entry at the end. Used by tests only.
 */
import type { BudgetName } from './budget';

export type Sample = () => Promise<string[]>;
export const SAMPLES: Partial<Record<BudgetName, Sample>> = {};
