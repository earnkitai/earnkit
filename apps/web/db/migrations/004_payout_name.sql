-- The basename or ENS name a payout address was picked by, for display only. payout_address is what we pay.
alter table kit.creators add column if not exists payout_name text;
