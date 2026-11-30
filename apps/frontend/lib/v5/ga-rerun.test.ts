/**
 * v3.8 G-A rerun (2026-11-30): regressions from Growth's rerun of the acceptance set, each against the saved payload
 * and the pages Growth fetched (trimmed fixtures in fixtures/pages/, served by a fake transport; never the network).
 * Binance Agent ID: a survey link that redirects twice inside binance.com, the announcement read through the CMS API
 * on a 202 challenge, length errors that say the length and the limit. Devpost: a blocked hackathon page looked up in
 * Devpost's public API and its /details/dates and /rules pages. DoraHacks: still information only, and the reason says
 * why. A platform page tied to its organizer only by the organizer's own site or tracked profile linking that page.
 */
import { after, afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from './db';
import { getProgram } from './programs';
import { BLOCKED_REASON, writePost } from './programs-api';
import { programProblems } from './program-checks';
import type { Program } from './program-file';
import { safeProbe } from './safe-fetch';
import { serve, type Site } from './fixtures/serve-site';

after(() => sql().end());

const TOKEN = 'g'.repeat(40);
/** The rerun's clock: Growth wrote at 6:14 AM IST on 2026-11-30, every program here still open. */
const NOW = new Date('2026-11-30T00:45:00Z');
const FIXTURES = join(import.meta.dirname, 'fixtures', 'pages');
const fixture = (name: string) => readFileSync(join(FIXTURES, name), 'utf8');
type Payload = { program: Record<string, unknown> } & Record<string, unknown>;
const payloadOf = (name: string) => JSON.parse(fixture(name)) as Payload;

const FLAGS = process.env.EARNKIT_FLAGS;
beforeEach(() => {
  process.env.EARNKIT_PROGRAMS_TOKEN = TOKEN;
});
afterEach(() => {
  delete process.env.EARNKIT_PROGRAMS_TOKEN;
  if (FLAGS === undefined) delete process.env.EARNKIT_FLAGS;
  else process.env.EARNKIT_FLAGS = FLAGS;
});

const post = (payload: unknown) =>
  new Request('https://earnkit.com/api/programs/write', {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });

/** One write against `site` (the link probe and the page reader both served by it), at the rerun's clock. */
const write = async (body: unknown, site: Site) => {
  const s = serve(site);
  const res = await writePost(post(body), { probe: (u) => safeProbe(u, s), readPage: s.read, now: NOW });
  return { status: res.status, json: (await res.json()) as Record<string, unknown>, requests: s.requests.map((r) => r.url) };
};
const handle = (h: string, profile_domain: string) => writePost(post({ action: 'handle', handle: h, profile_domain }), { now: NOW });

/** `p` with `over` on its program (and a new id, so tests never share a row). */
const withProgram = (p: Payload, over: Record<string, unknown>, top: Record<string, unknown> = {}): Payload => ({ ...p, ...top, program: { ...p.program, ...over } });

const html = (body: string) => ({ status: 200, body });
const json = (body: string) => ({ status: 200, body, contentType: 'application/json' });

// ---- 1. Binance Agent ID ----

const BINANCE = payloadOf('binance-agent-id.payload.json');
const BINANCE_PAGE = 'https://www.binance.com/en/support/announcement/detail/95f5dbe0ea674a48a739b59e046648bf';
const BINANCE_API = 'https://www.binance.com/bapi/composite/v1/public/cms/article/detail/query?articleCode=95f5dbe0ea674a48a739b59e046648bf';
const SURVEY = 'https://app.binance.com/uni-qr/user-survey/fb26d2bd25e04329b1ba77c7b3811d23';
const SURVEY_HOP = 'https://www.binance.com/bapi/fe/qrcode/share_link_page/uni-qr/user-survey/fb26d2bd25e04329b1ba77c7b3811d23';
const SURVEY_PAGE = 'https://www.binance.com/survey/fb26d2bd25e04329b1ba77c7b3811d23';
/** binance.com as Growth met it: the announcement a WAF 202 (both user agents), the CMS API 200, the survey two hops then a 202. */
const BINANCE_SITE: Site = {
  [BINANCE_PAGE]: { plain: { status: 202, body: fixture('binance-waf-202.html') } },
  [BINANCE_API]: { plain: json(fixture('binance-agent-id-cms.json')) },
  [SURVEY]: { plain: { status: 302, body: '', location: SURVEY_HOP } },
  [SURVEY_HOP]: { plain: { status: 302, body: '', location: SURVEY_PAGE } },
  [SURVEY_PAGE]: { plain: { status: 202, body: '' } },
};

test("1c: Growth's first Binance write (setup, each_time and a todo over their limits) names each field, its length and the limit", () => {
  const long = withProgram(BINANCE, {
    setup: ['deploy contract(s) on BNB Chain', `${'verify and open-source the contract code on BscScan, '.repeat(2)}then publish`],
    each_time: ['x'.repeat(81)],
    submission_requirements: (BINANCE.program.submission_requirements as Record<string, unknown>[]).map((r, i) => (i === 2 ? { ...r, todo: 'the BNB Chain contract addresses the project deployed', need: 'n'.repeat(45) } : r)),
    summary: 's'.repeat(95),
    short_title: 't'.repeat(50),
  }).program as unknown as Program;
  const problems = programProblems(long, NOW);
  assert.ok(problems.includes('setup.1: 118 characters; the limit is 80, shorten it'), problems.join('\n'));
  assert.ok(problems.includes('each_time.0: 81 characters; the limit is 80, shorten it'));
  assert.ok(problems.includes('submission_requirements.2.todo: 53 characters; the limit is 40, shorten it'));
  assert.ok(problems.includes('summary: 95 characters; the limit is 90, shorten it'));
  assert.ok(problems.includes('submission_requirements.2.need: 45 characters; the limit is 40, shorten it'));
  assert.ok(problems.includes('short_title: 50 characters; the limit is 48, shorten it'));
  assert.ok(problems.every((x) => !/Too big/.test(x)));
});

test('1c: an over-long quote in the write envelope says its length and the limit too', async () => {
  const out = await write(withProgram(BINANCE, {}, { amount_quote: 'q'.repeat(301) }), BINANCE_SITE);
  assert.equal(out.status, 400);
  assert.deepEqual(out.json.problems, ['amount_quote: 301 characters; the limit is 300, shorten it']);
});

test("1a+1b: Growth's Binance retry goes live: the survey link's binance.com redirects are followed, the 202 announcement is read from the CMS API", async () => {
  const out = await write(BINANCE, BINANCE_SITE);
  assert.equal(out.status, 200, JSON.stringify(out.json));
  assert.equal(out.json.result, 'created');
  assert.equal(out.json.live, true);
  // The CMS article links the survey, so the submission link is on the official page: not information only.
  assert.equal(out.json.info_only, false);
  assert.equal(out.json.organizer, 'new');
  assert.match(String(out.json.reason), /quotes read from Binance's announcement API \(the official page blocked our reader \(AWS WAF\)\)/);
  assert.ok(out.requests.includes(SURVEY_PAGE) && out.requests.includes(BINANCE_API));
  const row = (await getProgram('binance-wallet-agent-id-hackathon'))!;
  assert.equal(row.file.submission_url, SURVEY);
  assert.deepEqual(row.file.chains, ['bnb']);
});

test('1a: the same write with the survey redirecting off binance.com is still refused, the other site never requested', async () => {
  const away = 'https://www.binance.com.evil.example/survey';
  const out = await write(withProgram(BINANCE, { id: 'binance-agent-id-away' }), { ...BINANCE_SITE, [SURVEY]: { plain: { status: 302, body: '', location: away } } });
  assert.equal(out.status, 400);
  assert.deepEqual(out.json.problems, ['submission_url: doesn\'t load (redirects to another site (www.binance.com.evil.example))']);
  assert.ok(!out.requests.includes(away));
});

test('1b: @BinanceWallet recorded with binance.com (as Growth did) makes the same write organizer-confirmed', async () => {
  assert.equal((await handle('@BinanceWallet', 'binance.com')).status, 200);
  const out = await write(withProgram(BINANCE, { id: 'binance-agent-id-confirmed' }, { handle: 'BinanceWallet' }), BINANCE_SITE);
  assert.equal(out.status, 200, JSON.stringify(out.json));
  assert.equal(out.json.organizer, 'confirmed');
  assert.equal(out.json.info_only, false);
});

// ---- 2. Devpost ----

const REDDIT = payloadOf('devpost-reddit.payload.json');
const REDDIT_PAGE = 'https://redditgameofday2026.devpost.com/';
const DEVPOST_API = (term: string) => `https://devpost.com/api/hackathons?search=${encodeURIComponent(term)}`;
const CLOUDFLARE = { status: 403, body: fixture('devpost-cloudflare-403.html') };
/** Devpost as Railway meets it: every hackathon page behind Cloudflare; the API answers. */
const devpost = (extra: Site = {}): Site => ({
  [REDDIT_PAGE]: { plain: CLOUDFLARE },
  [`${REDDIT_PAGE}details/dates`]: { plain: CLOUDFLARE },
  [`${REDDIT_PAGE}rules`]: { plain: CLOUDFLARE },
  [DEVPOST_API('redditgameofday2026')]: { plain: json(fixture('devpost-api-reddit.json')) },
  ...extra,
});
/** Growth's Reddit write with quotes in the API's words ("$35,000", "Nov 11 - Dec 08, 2026"). */
const redditApiQuotes = (id: string) => withProgram(REDDIT, { id }, { amount_quote: '$35,000', deadline_quote: 'Nov 11 - Dec 08, 2026' });

test("2: Growth's Reddit payload, page blocked, quotes not in the API's words: live information only as today, the reason says the API was searched", async () => {
  const out = await write(REDDIT, devpost());
  assert.equal(out.status, 200, JSON.stringify(out.json));
  assert.equal(out.json.info_only, true);
  assert.equal(out.json.organizer, 'new');
  const reason = String(out.json.reason);
  assert.match(reason, new RegExp(`information only: ${BLOCKED_REASON}; the quotes are not in Devpost's hackathon API either`));
  assert.ok(out.requests.includes(DEVPOST_API('redditgameofday2026')));
});

test("2: quotes in the API entry's words pass: live, not information only, the reason names Devpost's hackathon API", async () => {
  const out = await write(redditApiQuotes('reddit-api-quotes'), devpost());
  assert.equal(out.status, 200, JSON.stringify(out.json));
  assert.equal(out.json.info_only, false);
  assert.match(String(out.json.reason), /quotes read from Devpost's hackathon API \(the official page blocked our reader \(Cloudflare\)\)/);
  assert.equal((await getProgram('reddit-api-quotes'))!.file.info_only, undefined);
});

test('2: only the entry whose url host is the page host counts; a look-alike host is ignored', async () => {
  const fake = JSON.stringify({ hackathons: [{ title: 'Reddit Game of the Day Hackathon', url: 'https://redditgameofday2026.devpost.com.evil.example/', prize_amount: '$<span data-currency-value>35,000</span>', submission_period_dates: 'Nov 11 - Dec 08, 2026' }] });
  const site = devpost({
    [DEVPOST_API('redditgameofday2026')]: { plain: json(fake) },
    [DEVPOST_API('Reddit Game of the Day Hackathon')]: { plain: json(fake) },
  });
  const out = await write(redditApiQuotes('reddit-lookalike'), site);
  assert.equal(out.status, 200, JSON.stringify(out.json));
  assert.equal(out.json.info_only, true);
  assert.match(String(out.json.reason), new RegExp(BLOCKED_REASON));
});

test('2: a subdomain the search does not find is looked up by its words, then the title (Open Agentic Web)', async () => {
  const page = 'https://cognizant-agenticweb.devpost.com/';
  const p = withProgram(REDDIT, {
    id: 'agentic-web-title',
    organizer: 'Cognizant',
    title: 'Open Agentic Web Challenge',
    source_url: page,
    submission_url: page,
    pool_source_url: page,
    pool_usd: 10000,
    max_award_usd: 5000,
    reward: '$10,000 in prizes',
    summary: '$10,000 in prizes',
    ends_at: '2027-01-11T16:00:00Z',
    tz: 'UTC',
  }, { amount_quote: '$10,000', deadline_quote: 'Nov 11, 2026 - Jan 11, 2027' });
  const out = await write(p, {
    [page]: { plain: CLOUDFLARE },
    [DEVPOST_API('cognizant-agenticweb')]: { plain: json('{"hackathons":[],"meta":{"total_count":0}}') },
    [DEVPOST_API('cognizant agenticweb')]: { plain: json('{"hackathons":[],"meta":{"total_count":0}}') },
    [DEVPOST_API('Open Agentic Web Challenge')]: { plain: json(fixture('devpost-api-agentic-web.json')) },
  });
  assert.equal(out.status, 200, JSON.stringify(out.json));
  assert.equal(out.json.info_only, false);
  assert.match(String(out.json.reason), /quotes read from Devpost's hackathon API/);
});

test("2: a blocked main page whose /rules page loads is read there; Growth's own quotes pass and the reason names the pages", async () => {
  const rules = '<html><body><h1>Official Rules</h1><p>$35,000 in prizes</p><p>Deadline: Dec 8, 2026 @ 6:00pm PST</p></body></html>';
  const out = await write(withProgram(REDDIT, { id: 'reddit-rules-page' }), devpost({ [`${REDDIT_PAGE}rules`]: { plain: html(rules) } }));
  assert.equal(out.status, 200, JSON.stringify(out.json));
  assert.equal(out.json.info_only, false);
  assert.match(String(out.json.reason), /quotes read from Devpost's \/details\/dates and \/rules pages/);
});

test('2: the variants are not read when the main page loads (one request for a readable page)', async () => {
  const page = `<html><body>${'<p>Build daily games on Reddit.</p>'.repeat(40)}<p>$35,000 in prizes</p><p>Deadline: Dec 8, 2026 @ 6:00pm PST</p></body></html>`;
  const out = await write(withProgram(REDDIT, { id: 'reddit-readable' }), devpost({ [REDDIT_PAGE]: { plain: html(page) } }));
  assert.equal(out.status, 200, JSON.stringify(out.json));
  assert.equal(out.json.reason, 'new organizer: devpost.com is a shared or program platform, never tied to one organizer, and no page of Reddit\'s own site links https://redditgameofday2026.devpost.com/');
  assert.ok(!out.requests.some((u) => u.includes('/rules') || u.includes('/api/')));
});

// ---- 3. DoraHacks ----

const DELPHI = payloadOf('dorahacks-delphi.payload.json');
const DELPHI_PAGE = 'https://dorahacks.io/hackathon/delphi-agent-competition2/detail';
const DORA_WAF = { status: 405, body: fixture('dorahacks-waf-405.html') };

test("3: Growth's Delphi payload stays live information only, and the reason says DoraHacks cannot be read honestly", async () => {
  const out = await write(DELPHI, { [DELPHI_PAGE]: { plain: DORA_WAF } });
  assert.equal(out.status, 200, JSON.stringify(out.json));
  assert.equal(out.json.info_only, true);
  assert.match(String(out.json.reason), new RegExp(`information only: ${BLOCKED_REASON}; DoraHacks' bot check refuses any reader that names itself, and DoraHacks offers no public read path for one`));
  // No request without the EarnKit marker: only the two verifier user agents were tried.
  assert.deepEqual(out.requests, [DELPHI_PAGE, DELPHI_PAGE]);
});

// ---- 4. Platform pages and their organizer ----

const GENSYN_NEWS = 'https://www.gensyn-rerun.ai/news/delphi';
const gensynSite = (linked: string): Site => ({
  [DELPHI_PAGE]: { plain: DORA_WAF },
  [GENSYN_NEWS]: { plain: html(`<html><body><p>Our competition is live.</p><a href="${linked}">Enter on DoraHacks</a></body></html>`) },
});

test("4: the organizer's own site (its tracked handle's domain, the write's evidence_url) links the exact DoraHacks page: organizer confirmed", async () => {
  await handle('@gensyn_rerun', 'gensyn-rerun.ai');
  const out = await write(withProgram(DELPHI, { id: 'delphi-confirmed' }, { handle: 'gensyn_rerun', evidence_url: GENSYN_NEWS }), gensynSite(DELPHI_PAGE));
  assert.equal(out.status, 200, JSON.stringify(out.json));
  assert.equal(out.json.organizer, 'confirmed');
  // What it does to information only stays: the page is still walled, the quotes unverified.
  assert.equal(out.json.info_only, true);
  assert.match(String(out.json.reason), /^organizer confirmed: https:\/\/www\.gensyn-rerun\.ai\/news\/delphi, on Gensyn's own site, links https:\/\/dorahacks\.io\/hackathon\/delphi-agent-competition2\/detail; information only/);
  assert.equal((await getProgram('delphi-confirmed'))!.file.new_organizer, undefined);
});

test('4: not confirmed: the site links another hackathon; another organizer on DoraHacks; an evidence page off the tied domain', async () => {
  await handle('@gensyn_rerun', 'gensyn-rerun.ai');
  const other = await write(
    withProgram(DELPHI, { id: 'delphi-unlinked' }, { handle: 'gensyn_rerun', evidence_url: GENSYN_NEWS }),
    gensynSite('https://dorahacks.io/hackathon/some-other-hackathon/detail'),
  );
  assert.equal(other.json.organizer, 'new', JSON.stringify(other.json));
  // Gensyn's confirmed DoraHacks program never ties dorahacks.io: another organizer there stays new, handle or not.
  await write(withProgram(DELPHI, { id: 'delphi-confirmed-2' }, { handle: 'gensyn_rerun', evidence_url: GENSYN_NEWS }), gensynSite(DELPHI_PAGE));
  const t3 = 'https://dorahacks.io/hackathon/t3-build-scale-grant';
  // Terminal 3's write citing Gensyn's page: gensyn-rerun.ai is not tied to Terminal 3.
  const stranger = await write(
    withProgram(DELPHI, { id: 't3-stranger', organizer: 'Terminal 3', source_url: t3, submission_url: t3, pool_source_url: t3 }, { evidence_url: GENSYN_NEWS }),
    { [t3]: { plain: DORA_WAF }, [GENSYN_NEWS]: { plain: html(`<a href="${t3}">T3</a>`) } },
  );
  assert.equal(stranger.status, 200, JSON.stringify(stranger.json));
  assert.equal(stranger.json.organizer, 'new');
  // An evidence page on a domain not tied to the organizer clears nothing, even linking the exact page.
  const untied = await write(withProgram(DELPHI, { id: 'delphi-untied', organizer: 'Gensyn Two' }, { evidence_url: GENSYN_NEWS }), gensynSite(DELPHI_PAGE));
  assert.equal(untied.json.organizer, 'new');
});

test("4: a tracked handle whose profile names the hackathon's Devpost host confirms it, and re-marks the program already live (#191 path)", async () => {
  const live = await write(withProgram(REDDIT, { id: 'reddit-remark' }), devpost());
  assert.equal(live.json.organizer, 'new');
  const h = await handle('@reddit_rerun', 'redditgameofday2026.devpost.com');
  const body = (await h.json()) as { confirmed: string[] };
  assert.ok(body.confirmed.includes('reddit-remark'), JSON.stringify(body));
  const row = (await getProgram('reddit-remark'))!;
  assert.equal(row.file.new_organizer, undefined);
  assert.equal(row.file.info_only, true);
  const [w] = await sql()<{ reason: string }[]>`SELECT reason FROM program_writes WHERE program_id = 'reddit-remark' AND action = 'organizer' ORDER BY id DESC LIMIT 1`;
  assert.equal(w?.reason, '@reddit_rerun ties redditgameofday2026.devpost.com');
  // The bare platform host ties nothing.
  assert.deepEqual(((await (await handle('@devpost_rerun', 'devpost.com')).json()) as { confirmed: string[] }).confirmed, []);
});

test("4: a confirmed write on the organizer's own site that links its Devpost page re-marks that organizer's program there, not another's", async () => {
  const pico = 'https://pico-rerun.devpost.com/';
  const devpostProgram = (id: string, organizer: string) =>
    withProgram(REDDIT, { id, organizer, source_url: pico, submission_url: pico, pool_source_url: pico });
  const blocked: Site = { [pico]: { plain: CLOUDFLARE } };
  assert.equal((await write(devpostProgram('pico-mine', 'XR Rerun'), blocked)).json.organizer, 'new');
  assert.equal((await write(devpostProgram('pico-theirs', 'Someone Else'), blocked)).json.organizer, 'new');
  await handle('@xr_rerun', 'xr-rerun.io');
  const own = 'https://xr-rerun.io/space-program';
  const ownPage = `<html><body>${'<p>Build for PICO.</p>'.repeat(60)}<p>Up to $50,000 for the space program</p><p>Applications close March 15, 2027.</p><a href="${pico}">Devpost</a><a href="https://xr-rerun.io/apply">Apply</a></body></html>`;
  const out = await write(
    {
      ...REDDIT,
      amount_quote: 'Up to $50,000',
      deadline_quote: 'Applications close March 15, 2027.',
      handle: 'xr_rerun',
      program: {
        ...REDDIT.program,
        id: 'xr-own-site',
        organizer: 'XR Rerun',
        source_url: own,
        submission_url: 'https://xr-rerun.io/apply',
        pool_source_url: undefined,
        sign_in: 'none',
        platform_name: undefined,
        pool_usd: undefined,
        max_award_usd: 50000,
        reward: 'Up to $50,000 per team',
        summary: 'Up to $50,000',
        ends_at: '2027-03-15T23:59:00Z',
        tz: 'UTC',
      },
    },
    { [own]: { plain: html(ownPage) }, 'https://xr-rerun.io/apply': { plain: html('<p>Apply</p>') } },
  );
  assert.equal(out.status, 200, JSON.stringify(out.json));
  assert.equal(out.json.organizer, 'confirmed');
  assert.equal((await getProgram('pico-mine'))!.file.new_organizer, undefined);
  assert.equal((await getProgram('pico-theirs'))!.file.new_organizer, true);
});
