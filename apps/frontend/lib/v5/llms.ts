/**
 * The text at /llms.txt. Site v1: it opens with the new direction (what EarnKit is, who it is for, the three steps, how
 * to start, the company), then a separate part keeps the grant tools and the MCP details as they were.
 */
import { AGENTS, MCP_URL, type Agent } from './agents';
import { FIND_DESCRIPTION, RECORD_DESCRIPTION, SCREEN_DESCRIPTION, SHOW_REPLY, TRACK_DESCRIPTION } from './tool-text';
import { APPROVAL_LINE, DOCS_DELETE, DOCS_NEXT, DOCS_READER, DOCS_SEES } from './site-copy';
import { flagOn } from './flags';
import { CONTACT_EMAIL, HOME_ABOUT, HOME_STEPS, LINKEDIN_URL, START_URL, X_URL } from './home-copy';
import { DOCS_SEES_PROOF, FIND_PROOF_TEXT, SCREEN_DESCRIPTION_PROOF, SORT_LINE } from './proof-copy';

/** llms.txt's first session step (L25-7, v6.1.16): find first, record once signed in. */
export const LLMS_SESSION_FIRST = 'The agent calls find with the project it is in; once signed in, record with get.';

/** One agent's way in: its commands and the steps after them when it has commands, its message, else its steps. */
function connectLines(a: Agent): string {
  const text = a.code
    ? [a.code, a.after, a.afterCode, a.last].filter(Boolean).join('\n')
    : a.message ?? a.steps.join(' ');
  return text.includes('\n') ? `- ${a.name}:\n${text.split('\n').map((l) => `    ${l}`).join('\n')}` : `- ${a.name}: ${text}`;
}

/** The text, main's with `proof` false; v3.9 `proof_first` adds the sort line, where proof comes from, and the flag's tool words. Pure. */
const textOf = (proof: boolean): string => {
  const sees = proof ? DOCS_SEES_PROOF : DOCS_SEES;
  return `# EarnKit

> ${HOME_ABOUT}

## Who it is for

A founder who wants to earn a first dollar from something of their own.

## The three steps

${HOME_STEPS.map((x, i) => `${i + 1}. ${x.name}. ${x.line}`).join('\n')}

## How to start

Press "Start earning" on https://earnkit.com/. It opens ${START_URL} on X. Send a message there.
The guide is at https://earnkit.com/docs: what EarnKit does, how a day goes, what you need and how to start.

## Company and contact

EarnKit is a product of Tokenfi Inc.
Contact: ${CONTACT_EMAIL}
X: ${X_URL}
LinkedIn: ${LINKEDIN_URL}
Terms: https://earnkit.com/terms

---

# EarnKit grant tools

Everything below is about the grant tools, which stay as they are. Their page is https://earnkit.com/grants.

EarnKit finds the grants, hackathons and investments a builder's repo fits, pre-fills every
application from the repo, and tracks the result. It runs inside the builder's own agent.
Free. Nothing to sign up for.
${proof ? `\n${SORT_LINE}\n` : ''}
## Connect

EarnKit is an MCP server: ${MCP_URL}

Clients connect with standard MCP OAuth. Each connected agent is one anonymous installation until
the builder signs in once.

${AGENTS.map(connectLines).join('\n')}
- Any other MCP client: add ${MCP_URL} as a remote server

Every agent's steps: https://earnkit.com/docs#install

Then ask your agent: "What can I earn?"

## ${DOCS_NEXT.title}

${DOCS_NEXT.lines.map((l, i) => `${i + 1}. ${l}`).join('\n')}

## ${DOCS_SEES.title}

${sees.can}
${sees.cannot}

## ${DOCS_DELETE.title}

${DOCS_DELETE.text}

## How a session goes

1. ${LLMS_SESSION_FIRST} EarnKit reads the public repo; for a private repo it uses what the agent reports.
2. The reply lists every program the repo fits, money first, with the application pre-filled from
   the record and the repo, and what is one change away. The agent's rule: ${SHOW_REPLY}
3. The builder says yes. The agent calls track with started, drafts and submits in its own browser,
   then calls track with applied. EarnKit never submits.
4. The agent calls track with the result, won or rejected. Once results are due, EarnKit asks how it went until one is recorded.

## The four tools

- find: ${FIND_DESCRIPTION}${proof ? FIND_PROOF_TEXT : ''}
- track: ${TRACK_DESCRIPTION}
- record: ${RECORD_DESCRIPTION}
- screen: ${proof ? SCREEN_DESCRIPTION_PROOF : SCREEN_DESCRIPTION}

## The record

The first find gives a one-time sign-in link, earnkit.com/link/<code>. The builder signs in once
with GitHub, and from then on every agent of theirs shares one record and one list of applications.
${APPROVAL_LINE} The record page is https://earnkit.com/me, where the builder can also edit or delete
everything. Unlinked agents keep working with no sign-in.

## Screening

A program's reviewer is marked by EarnKit.${proof ? ` ${SORT_LINE}` : ''}
Their agent calls screen with the applicant list, as its description above says. Each comes back used, live, building, unverified or flagged, with the public
evidence behind it: the repo, the chain and the site, 10 applicants a page. A reviewer never sees a
builder's record, another program's name, screens or results, or another applicant's text. A
program's reviewers share its screens and results, which stay with the program when a reviewer
leaves. A reviewer never posts the result of their own application. Results come once a day, within
24 hours, and are kept 180 days with the program's decisions.

## Program pages

Every listed program has a public guide at https://earnkit.com/programs/<id>: the money, when it
closes, who can apply, what the form asks, the rules and the sources. The list is at
https://earnkit.com/programs.

## For researchers

The programs API is public and read only: https://earnkit.com/api/programs
(?category=grant|hackathon|investment|bounty, ?status=active|upcoming).
Counts only: https://earnkit.com/api/stats

## Reader

${DOCS_READER.text}

## What EarnKit does not do

It does not submit applications, hold a wallet, sell data or email builders. Rewards come from
each program's organizer. Terms: https://earnkit.com/terms
`;
};

/** /llms.txt as main serves it, every flag off. */
export const LLMS_TEXT = textOf(false);
/** /llms.txt by the flags on, read at call time. */
export const llmsText = (env?: Record<string, string | undefined>): string => textOf(flagOn('proof_first', env));
