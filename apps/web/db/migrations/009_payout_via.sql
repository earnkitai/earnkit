-- v7.1 Task 6: how the creator picked their payout address ('base': Base Account, 'wallet': their own), for the
-- paid page's "In your Base Account, as USDC" or "In your wallet, as USDC". Null for addresses saved before this.
alter table kit.creators add column if not exists payout_via text;
