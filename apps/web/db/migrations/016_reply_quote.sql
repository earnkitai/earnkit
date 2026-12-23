-- v7.4 reply and quote: two cheaper formats under a founder's post on X. A reply (0.25x the post, $5 floor) and
-- a quote post (0.5x the post, $10 floor). Both name the founder's post they are for (target_post_id, target_url).
-- Additive and idempotent.

alter table kit.creators add column if not exists price_reply int;
alter table kit.creators add column if not exists price_quote int;

-- Drop the format check whatever name it was generated with (007 left it unnamed), then add it back with five formats.
do $$
declare c record;
begin
  for c in
    select con.conname from pg_constraint con
    where con.conrelid = 'kit.bookings'::regclass and con.contype = 'c' and pg_get_constraintdef(con.oid) like '%format%podcast%'
  loop
    execute format('alter table kit.bookings drop constraint %I', c.conname);
  end loop;
end $$;
alter table kit.bookings drop constraint if exists bookings_format_check;
alter table kit.bookings add constraint bookings_format_check check (format in ('post', 'video', 'podcast', 'reply', 'quote'));

-- The founder's post a reply or a quote is for: its id (from parsePostUrl) and its x.com link.
alter table kit.bookings add column if not exists target_post_id text;
alter table kit.bookings add column if not exists target_url text;

-- Quote post on by default, for new creators and for every creator from before 016 (once: a creator who turns it
-- off later keeps it off, since a migration runs once). Reply stays off: X has no Paid partnership label on
-- replies (owner, 2026-12-23), so it is not in FORMATS_ON_SALE (lib/formats.ts).
alter table kit.creators alter column formats_on set default '{post,video,quote}';
update kit.creators set formats_on = array_append(formats_on, 'quote') where not ('quote' = any(formats_on));
