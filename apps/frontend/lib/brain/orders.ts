/**
 * Brain v2.0: the orders and the gates, as data, and one pure function from a project's facts to a day's orders.
 * This file replaces the playbook's step text. An order is a goal, what done looks like, and facts: no how-to. The
 * `goal` and `done` of an order are fixed text written here; nothing a founder, a buyer or a web page wrote is ever
 * in them. The offer travels in `facts`. Brain v2.3: who the founder is, what the company is, the idea and who buys
 * are the confirmed record (record.ts), which travels once in the day reply's `record`; the material links travel
 * once in its `links`. No order repeats either. With no
 * confirmed record the only orders are the ones in PRE_RECORD.
 */
import { materialOrder, type MaterialKind } from './materials';
import type { Role, Stage } from './projects';
import { RECORD_ORDER, type Rec } from './record';
import type { Lane } from './usage';

/** First messages in one day's batch, at most. Carried drafts count in. The first-message order lists that many people at most. */
export const FIRST_MAX = 15;
/** Follow-ups and replies in one day's batch, at most, together. Carried drafts count in. */
export const OTHER_MAX = 10;
/** A person is due one follow-up this many dates after the first message. */
export const FOLLOW_UP_AFTER_DAYS = 4;
/** The review date: this many days after the first send. */
export const REVIEW_AFTER_DAYS = 30;
/** Validate is met at this many verified live payments, or at one by the review date. */
export const PAYMENTS_FOR_BUILD = 2;
/** Sell is met at this many verified payments, or this many days after the first send. */
export const PAYMENTS_FOR_DELIVER = 10;
export const DAYS_FOR_DELIVER = 70;
/** The order of channels a first message is tried on. */
export const DRAFT_CHANNELS = ['x_dm', 'linkedin', 'email'] as const;

/** Brain v2.1: the order that asks Growth for people, the sources it goes through in order, and its limits. */
export const PEOPLE_ORDER = 'sell-people';
export const PEOPLE_SOURCES = ['x', 'linkedin', 'email'] as const;
/** Suggested people in one day, at most. */
/** A person who wrote in first: suggested like anyone else, shown first in the brief. No order reads this source. */
export const INBOUND = 'inbound';
export const SUGGEST_SOURCES = [INBOUND, ...PEOPLE_SOURCES] as const;
/** First drafts that may wait for people the founder has not answered on: as many as one brief shows. */
export const SUGGESTED_DRAFTS_MAX = 10;
export const SUGGEST_PER_DAY = 20;
/** The order pauses while this many suggested people wait for the founder's answer. */
export const UNANSWERED_MAX = 50;
/** What the people orders read (people.ts `peopleFacts`). */
export type PeopleFacts = {
  /** Suggestions today's order asks for: 0 while the list is full. */
  wanted: number;
  /** The sources still open, in order. */
  sources: readonly string[];
  /** Approved people with no first message yet, by channel. */
  draftFor: Readonly<Record<string, readonly string[]>>;
  /** Suggested people who wait for the founder's answer. A first draft may wait with them. */
  waiting: number;
  /** First drafts today's batch has room for. */
  room: number;
};

/** Brain v2.2: the order for the day's post and comments, and the order for grant applications. */
export const CONTENT_ORDER = 'content-post';
export const GRANTS_ORDER = 'grants-apply';
/**
 * What the content order reads. `post` and `comment`: how many today's batch has room for. `checked`: numbers the
 * brain checked or recorded. `reported`: bots' claims, labelled as such. Zeros are left out.
 */
export type ContentFacts = {
  post: number;
  comment: number;
  checked: { payments?: number; verified?: string; sent?: number; streak?: number; post_streak?: number };
  reported: { replied?: number; calls?: number; shipped?: string };
};

/** What `ordersFor` and `exitMet` read. day.ts fills it from rows the brain wrote or checked. */
export type DayFacts = {
  /** Brain v2.3: the confirmed record, or null. Nothing but the orders of PRE_RECORD is issued without it. */
  record: Rec | null;
  /** A record is proposed and waits for the founder's yes. */
  proposed: boolean;
  /** The project was made with an idea (a raw note, never shown), or is past intake. */
  noted: boolean;
  /** Orders with a done result since the project entered its stage. */
  done: ReadonlySet<string>;
  /** The offer card is set: product, promise, price and currency. */
  offerSet: boolean;
  /** A test payment on the payment link is verified. */
  testPaid: boolean;
  /** The terms page has every field it needs. */
  termsLive: boolean;
  legalReviewed: boolean;
  /** People due a follow-up today. */
  followUps: readonly string[];
  /** Verified payments with no welcome yet. */
  newBuyers: number;
  /** Verified live payments that count. */
  payments: number;
  /** Dates since the first send, or null before it. */
  daysSinceFirstSend: number | null;
  /** A deploy is recorded since the project entered build. */
  deployedSinceBuild: boolean;
  /** Drafts carried into today from an unsent batch: they lower today's `max`. */
  carriedFirst: number;
  carriedOther: number;
  people: PeopleFacts;
  content: ContentFacts;
  /** Brain v2.2: the programs to apply to (grants.ts `grantFacts`) and the room for applications in today's batch. */
  grants: { programs: readonly { id: string; name: string; money: string; closes?: string; gap?: string }[]; asOf?: string; done: boolean; room: number };
  /** Brain v2.3: the materials today's orders ask for: every missing kind of the kit, or one video once it is complete. */
  materialsDue: readonly MaterialKind[];
  /** Brain v2.3: every kind of the kit has a link. Until then no first message is ordered. */
  kitReady: boolean;
  /** The lines an order shows. Each is the founder's own text as stored, or a value the brain made. */
  lines: {
    promise?: string;
    price?: string;
    pay?: string;
    terms?: string;
    payment_tag?: string;
    terms_missing?: readonly string[];
    deliver_by?: string;
    delivery_days?: number;
    sent_so_far?: number;
  };
};
/** The project is ready to sell: one computed condition, in place of a "confirm ready" step. Pure. */
export const readyToSell = (f: Pick<DayFacts, 'offerSet' | 'testPaid' | 'termsLive' | 'legalReviewed'>): boolean => f.offerSet && f.testPaid && f.termsLive && f.legalReviewed;

export type Order = { id: string; lane: Lane; role: Role; goal: string; done: string; facts?: Record<string, unknown> };
type OrderDef = {
  id: string;
  stages: readonly Stage[];
  lane: Lane;
  role: Role;
  goal: string;
  done: string;
  /** Whether the order is issued today. */
  due: (f: DayFacts) => boolean;
  facts?: (f: DayFacts) => Record<string, unknown>;
};

const once = (id: string) => (f: DayFacts): boolean => !f.done.has(id);
/** Drops keys with nothing in them, so a reply never carries null or an empty list. */
const filled = (o: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '' && !(typeof v === 'object' && Object.keys(v).length === 0)));
/** Drops zeros and keys with nothing in them: a true zero is not a number to post about. */
const positive = (o: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== 0 && v !== ''));
const SELL_STAGES = ['validate', 'build', 'sell', 'deliver'] as const;
/** The orders of a project with no confirmed record. No other order is issued until the founder confirms one. */
export const PRE_RECORD: readonly string[] = ['intake-ideas', RECORD_ORDER];

export const ORDERS: readonly OrderDef[] = [
  {
    id: 'intake-ideas', stages: ['intake'], lane: 'start', role: 'researcher',
    goal: 'Find 3 ideas the founder could sell this month.',
    done: '3 ideas, each with who pays and why now, for the founder to pick one.',
    due: (f) => !f.noted && !f.proposed,
  },
  {
    id: RECORD_ORDER, stages: ['intake', ...SELL_STAGES], lane: 'start', role: 'chief',
    goal: 'Write the record with the founder: his name, who he is, the company, the idea, who buys, his links. Ask him and guess nothing.',
    done: 'The event record_set is in the report. He confirms it in the next brief.',
    due: (f) => f.noted && !f.proposed,
  },
  {
    id: 'intake-researcher-demand', stages: ['intake'], lane: 'start', role: 'researcher',
    goal: 'Check that people already pay to solve this problem.',
    done: 'One paragraph of evidence with its sources.',
    due: once('intake-researcher-demand'),
  },
  {
    id: 'intake-cto-delivery-paragraph', stages: ['intake'], lane: 'start', role: 'cto',
    goal: 'Say what can be delivered to a buyer in 7 days.',
    done: 'One paragraph the offer can promise.',
    due: once('intake-cto-delivery-paragraph'),
  },
  {
    id: 'intake-growth-count', stages: ['intake'], lane: 'start', role: 'growth',
    goal: 'Count the people with this problem the founder can reach.',
    done: 'A number, and where those people are.',
    due: once('intake-growth-count'),
  },
  {
    id: 'intake-chief-card', stages: ['intake'], lane: 'start', role: 'chief',
    goal: 'Agree the first offer with the founder.',
    done: 'The offer is set: product, promise, one-time price, delivery days and seller.',
    due: (f) => !f.offerSet,
  },
  {
    id: 'validate-cto-payment-link', stages: ['validate'], lane: 'start', role: 'cto',
    goal: 'Make the Stripe payment link for the offer and prove it with a test payment.',
    done: 'The link is on the offer and one test payment is verified.',
    due: (f) => !f.testPaid,
    facts: (f) => filled({ price: f.lines.price, payment_tag: f.lines.payment_tag, pay: f.lines.pay }),
  },
  {
    id: 'validate-cto-terms-page', stages: ['validate'], lane: 'start', role: 'cto',
    goal: 'Set what the terms page still needs.',
    done: 'The terms page is live.',
    due: (f) => !f.termsLive,
    facts: (f) => filled({ missing: f.lines.terms_missing, terms: f.lines.terms }),
  },
  // Brain v2.3: the kit comes before Sell: every missing kit kind has its order every day. After it, one video a day by need.
  {
    id: materialOrder('one_pager'), stages: SELL_STAGES, lane: 'materials', role: 'growth',
    goal: 'Make the one-pager: one page a buyer or a grant reviewer reads in a minute.',
    done: 'Report its link as the event material, kind one_pager.',
    due: (f) => f.materialsDue.includes('one_pager'),
    facts: (f) => filled({ offer: f.lines.promise, price: f.lines.price }),
  },
  {
    id: materialOrder('website'), stages: SELL_STAGES, lane: 'materials', role: 'cto',
    goal: 'Make the website: one page that says the offer and links to the payment page.',
    done: 'Report its link as the event material, kind website.',
    due: (f) => f.materialsDue.includes('website'),
    facts: (f) => filled({ offer: f.lines.promise, price: f.lines.price, pay: f.lines.pay, terms: f.lines.terms }),
  },
  {
    id: materialOrder('deck'), stages: SELL_STAGES, lane: 'materials', role: 'growth',
    goal: 'Make the deck: at most 10 slides for a buyer or a grant reviewer.',
    done: 'Report its link as the event material, kind deck.',
    due: (f) => f.materialsDue.includes('deck'),
    facts: (f) => filled({ offer: f.lines.promise, payments: f.payments }),
  },
  {
    id: materialOrder('contract'), stages: SELL_STAGES, lane: 'materials', role: 'chief',
    goal: 'Make the contract template: one page a buyer signs, with what is delivered, by when, the price and refunds.',
    done: 'Report its link as the event material, kind contract.',
    due: (f) => f.materialsDue.includes('contract'),
    facts: (f) => filled({ offer: f.lines.promise, price: f.lines.price, terms: f.lines.terms }),
  },
  {
    id: materialOrder('demo_video'), stages: SELL_STAGES, lane: 'materials', role: 'cto',
    goal: 'Record a demo video of the product, 2 minutes at most.',
    done: 'Report its link as the event material, kind demo_video.',
    due: (f) => f.materialsDue.includes('demo_video'),
    facts: (f) => filled({ offer: f.lines.promise }),
  },
  {
    id: materialOrder('founder_video'), stages: SELL_STAGES, lane: 'materials', role: 'chief',
    goal: "Write a 60 second script and a shot list for the founder's video. He records it.",
    done: 'The founder has the script. When he has recorded it, its link is reported as the event material, with kind founder_video.',
    due: (f) => f.materialsDue.includes('founder_video'),
    facts: (f) => filled({ offer: f.lines.promise }),
  },
  {
    id: 'sell-replies', stages: SELL_STAGES, lane: 'sell', role: 'chief',
    goal: 'Draft a reply to every buyer message that has no answer.',
    done: 'One draft per message, in the batch.',
    due: readyToSell,
    facts: (f) => ({ max: Math.max(0, OTHER_MAX - f.carriedOther) }),
  },
  {
    id: 'sell-first', stages: ['validate', 'build', 'sell'], lane: 'sell', role: 'growth',
    goal: 'Draft a first message to each person below and to each suggested person in the brief.',
    done: 'One draft per person, in the batch. The founder approves the person and sends in one answer.',
    // Brain v2.3: no first message before the kit is complete.
    due: (f) => readyToSell(f) && f.kitReady && f.people.room > 0 && (Object.keys(f.people.draftFor).length > 0 || f.people.waiting > 0),
    facts: (f) => filled({ max: f.people.room, people: f.people.draftFor, offer: f.lines.promise, price: f.lines.price, pay: f.lines.pay, terms: f.lines.terms, sent_so_far: f.lines.sent_so_far }),
  },
  {
    id: 'sell-follow', stages: SELL_STAGES, lane: 'sell', role: 'growth',
    goal: `Draft one follow-up to each person below. Each got a first message at least ${FOLLOW_UP_AFTER_DAYS} days ago.`,
    done: 'One draft per person, in the batch. No second follow-up.',
    due: (f) => readyToSell(f) && f.followUps.length > 0,
    facts: (f) => ({ people: f.followUps.slice(0, OTHER_MAX) }),
  },
  {
    id: 'sell-welcome', stages: SELL_STAGES, lane: 'sell', role: 'chief',
    goal: 'Draft a welcome to each new buyer with the delivery date.',
    done: 'One draft per new buyer, in the batch.',
    due: (f) => f.newBuyers > 0,
    facts: (f) => filled({ new_buyers: f.newBuyers, deliver_by: f.lines.deliver_by }),
  },
  {
    id: PEOPLE_ORDER, stages: ['validate', 'build', 'sell'], lane: 'sell', role: 'growth',
    goal: 'Suggest people the founder already knows who fit the buyers in the record, one source after the other.',
    done: 'The people are in the report. A source that cannot be read is sent as source_unreadable.',
    due: (f) => f.people.wanted > 0 && f.people.sources.length > 0,
    facts: (f) => filled({ max: f.people.wanted, sources: [...f.people.sources] }),
  },
  {
    id: CONTENT_ORDER, stages: SELL_STAGES, lane: 'content', role: 'growth',
    goal: "Draft today's post and up to 3 comments on other people's posts.",
    done: 'Drafts in the batch, kind post or comment, no person.',
    due: (f) => f.offerSet && f.content.post + f.content.comment > 0,
    facts: (f) => filled({ max: positive({ post: f.content.post, comment: f.content.comment }), checked: positive(f.content.checked), reported: positive(f.content.reported) }),
  },
  {
    id: GRANTS_ORDER, stages: SELL_STAGES, lane: 'grants', role: 'researcher',
    goal: 'Draft an application to each program below.',
    done: 'One draft per program, kind application, program its id.',
    due: (f) => !f.grants.done && f.grants.room > 0 && f.grants.programs.length > 0,
    facts: (f) => ({ programs: f.grants.programs.slice(0, f.grants.room) }),
  },
  {
    id: 'build-cto-plan', stages: ['build'], lane: 'build', role: 'cto',
    goal: 'Plan the smallest build that keeps the promise to the buyers.',
    done: 'A plan of at most 5 pieces, the first one usable alone.',
    due: once('build-cto-plan'),
    facts: (f) => filled({ promise: f.lines.promise, delivery_days: f.lines.delivery_days }),
  },
  {
    id: 'build-ship', stages: ['build', 'sell', 'deliver'], lane: 'build', role: 'cto',
    goal: 'Ship the next usable piece of what the buyers paid for. Nothing else.',
    done: 'A deploy reported with its link, and one line on what a buyer can now do.',
    due: () => true,
    facts: (f) => filled({ promise: f.lines.promise, buyers: f.payments, deliver_by: f.lines.deliver_by }),
  },
];
export const ORDER_IDS: readonly string[] = ORDERS.map((o) => o.id);

const orderFrom = (o: OrderDef, f: DayFacts): Order => {
  const facts = o.facts ? o.facts(f) : {};
  return { id: o.id, lane: o.lane, role: o.role, goal: o.goal, done: o.done, ...(Object.keys(facts).length > 0 ? { facts } : {}) };
};
/** The orders a project in `stage` is issued today, in the order above. Pure. A killed project gets none. */
export const ordersFor = (stage: Stage, f: DayFacts): Order[] => ORDERS.filter((o) => PRE_RECORD.includes(o.id) === (f.record === null) && o.stages.includes(stage) && o.due(f)).map((o) => orderFrom(o, f));
/** One order by id with today's facts, whether or not it would be issued now: a day keeps the orders it was made with. Pure. */
export function orderOf(id: string, f: DayFacts): Order | null {
  const def = ORDERS.find((o) => o.id === id);
  return def ? orderFrom(def, f) : null;
}

/** The gates: where a project may move, and the condition in one line. A move always needs the founder's yes. */
export const GATES: readonly { id: string; from: Stage | 'start' | 'any'; to: readonly Stage[]; condition: string }[] = [
  { id: 'start', from: 'start', to: ['intake'], condition: 'An idea as a raw note, or none given.' },
  { id: 'intake>validate', from: 'intake', to: ['validate'], condition: 'The record is confirmed, the three checks are reported done, the offer is set, and the founder says yes.' },
  { id: 'validate>build', from: 'validate', to: ['build'], condition: `The founder says yes. The exit is met at ${PAYMENTS_FOR_BUILD} verified live payments, or 1 by day ${REVIEW_AFTER_DAYS}. Sensitive data needs the privacy review first.` },
  { id: 'build>sell', from: 'build', to: ['sell'], condition: 'The founder says yes. The exit is met when a deploy is recorded since the build began.' },
  { id: 'sell>deliver', from: 'sell', to: ['deliver'], condition: `The founder says yes. The exit is met at ${PAYMENTS_FOR_DELIVER} verified payments or ${DAYS_FOR_DELIVER} days after the first send.` },
  { id: 'deliver', from: 'deliver', to: ['sell', 'validate', 'killed'], condition: 'The founder says yes to one of the three.' },
  { id: 'killed', from: 'any', to: ['killed', 'validate'], condition: 'The founder says yes. Back to validate only for a project that was validated once, under the cap of 3 live projects.' },
];
/** The three intake checks the move to validate waits for. */
export const INTAKE_CHECKS = ['intake-researcher-demand', 'intake-cto-delivery-paragraph', 'intake-growth-count'] as const;
/** The stage a project moves to when its exit is met and the founder says yes. */
export const NEXT_STAGE: Partial<Record<Stage, Stage>> = { intake: 'validate', validate: 'build', build: 'sell', sell: 'deliver' };

/** What each exit asks for, in words: the hint in the brief and the warning on a move come from `exitMet` and this. */
export const EXIT_TEXT: Partial<Record<Stage, string>> = {
  validate: `${PAYMENTS_FOR_BUILD} verified live payments, or 1 by day ${REVIEW_AFTER_DAYS}`,
  build: 'a deploy recorded since the build began',
  sell: `${PAYMENTS_FOR_DELIVER} verified payments, or ${DAYS_FOR_DELIVER} days after the first send`,
};
/** The line a move gets when the founder said yes and the exit is not met. */
export const exitWarning = (stage: Stage): string => `Warning: the exit of ${stage} is not met. It asks for ${EXIT_TEXT[stage]}.`;

/** Whether the exit of `stage` is met by the facts, so the brief can ask the founder for the yes. Pure. */
export function exitMet(stage: Stage, f: DayFacts): boolean {
  switch (stage) {
    case 'intake':
      return f.record !== null && f.offerSet && INTAKE_CHECKS.every((id) => f.done.has(id));
    case 'validate':
      return f.payments >= PAYMENTS_FOR_BUILD || (f.payments >= 1 && f.daysSinceFirstSend !== null && f.daysSinceFirstSend >= REVIEW_AFTER_DAYS);
    case 'build':
      return f.deployedSinceBuild;
    case 'sell':
      return f.payments >= PAYMENTS_FOR_DELIVER || (f.daysSinceFirstSend !== null && f.daysSinceFirstSend >= DAYS_FOR_DELIVER);
    default:
      return false;
  }
}

/** An amount in a currency's smallest unit as text: `49.00 usd`. Pure. */
export function moneyText(amount: number, currency: string): string {
  const zeroDecimal = ['jpy'].includes(currency.toLowerCase());
  return `${zeroDecimal ? String(amount) : (amount / 100).toFixed(2)} ${currency.toLowerCase()}`;
}
