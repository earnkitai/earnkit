/**
 * v3.9 proof-first (#159, PR4): the pitch copy `proof_first` switches. Wins come from traction and team, not from more
 * applications: EarnKit sorts applicants by verifiable traction and team, with the evidence linked, and never says it
 * picks winners. EarnKit is not an analytics tool: the builder's own agent and cheap public sources gather the proof,
 * and onchain is one optional source. Each selector returns main's string with the flag off (site-copy.ts and
 * tool-text.ts keep main's constants unchanged), read at call time so the flag can depend on the request.
 *
 * The site pages are cached (the landing revalidates every 10 minutes, /llms.txt is static), so on the site the flag
 * follows `EARNKIT_FLAGS` at render time, never an owner/test preview. The tool descriptions are built per MCP request,
 * so a preview caller sees them.
 */
import { flagOn } from './flags';
import { DOCS_DESCRIPTION, DOCS_SCREEN, DOCS_SEES, HERO_SUB, HERO_TITLE, STEPS } from './site-copy';
import { FIND_DESCRIPTION, SCREEN_DESCRIPTION } from './tool-text';

type Env = Record<string, string | undefined>;
const on = (env?: Env): boolean => flagOn('proof_first', env);

/** The approved line (Jenil, Nov 30 2026): what a screen does for a program. */
export const SORT_LINE = 'EarnKit sorts applicants by verifiable traction and team, with the evidence linked.';
/** Where proof comes from: the builder's agent and public sources, onchain optional. */
export const PROOF_SOURCES = 'It is not an analytics tool: your agent reads your repo, and EarnKit checks public sources. Onchain is optional.';

export const HERO_TITLE_PROOF = 'Get funded for what you prove.';
export const HERO_SUB_PROOF = `Your agent gathers the proof of what you shipped and fills the forms. ${SORT_LINE}`;
export const STEPS_PROOF = ['Add EarnKit to your agent.', 'Ask your agent: What can I earn?', 'Say yes. It gathers the proof, fills the form and sends it, or hands you the draft to send.'];
export const DOCS_DESCRIPTION_PROOF = 'How to add EarnKit to your agent, where the proof comes from, how a session goes, your record, screening for programs, what program owners need to know, and how programs are checked.';
/** /docs and llms.txt "What EarnKit sees", flag on: where the proof comes from, in the `can` line (the docs' word cap). */
export const DOCS_SEES_PROOF = { ...DOCS_SEES, can: `EarnKit sees your public repos and pages, what your agent sends it, proof included, and the record you save. ${PROOF_SOURCES}` };
/** The screening card, flag on: the sort line leads. Under the docs' word cap, the never-shown and shared-screens sentences
 *  are left to the owners card (its first two lines) and llms.txt. */
export const DOCS_SCREEN_PROOF = {
  title: DOCS_SCREEN.title,
  text: `Hand your applicant list to your agent. ${SORT_LINE} Five groups: used (people outside the team use it), live (a site that loads, or a contract in use), building (recent code), unverified (nothing public we could check) and flagged (looks copied, or most of its users are wallets the team funded itself). We read the repo and its team, the site, and the chain only for contracts. Your reviewers decide who wins.`,
};

/** The find description's added sentence: the proof the agent passes itself, never asked of the builder. */
export const FIND_PROOF_TEXT =
  ' Reviewers look for verifiable traction and team, so pass the proof you can read yourself (live_url, users, the stats the repo or its deploy already shows) instead of asking the builder; chains only when the project is onchain.';
export const SCREEN_DESCRIPTION_PROOF = `${SORT_LINE} ${SCREEN_DESCRIPTION.replace('contracts: [{ chain, address }]', 'contracts: [{ chain, address }] (only for onchain projects)')}`;

export const heroTitle = (env?: Env): string => (on(env) ? HERO_TITLE_PROOF : HERO_TITLE);
export const heroSub = (env?: Env): string => (on(env) ? HERO_SUB_PROOF : HERO_SUB);
export const steps = (env?: Env): string[] => (on(env) ? STEPS_PROOF : STEPS);
export const docsDescription = (env?: Env): string => (on(env) ? DOCS_DESCRIPTION_PROOF : DOCS_DESCRIPTION);
export const docsSees = (env?: Env): typeof DOCS_SEES => (on(env) ? DOCS_SEES_PROOF : DOCS_SEES);
export const docsScreen = (env?: Env): { title: string; text: string } => (on(env) ? DOCS_SCREEN_PROOF : DOCS_SCREEN);
export const findDescription = (env?: Env): string => FIND_DESCRIPTION + (on(env) ? FIND_PROOF_TEXT : '');
export const screenDescription = (env?: Env): string => (on(env) ? SCREEN_DESCRIPTION_PROOF : SCREEN_DESCRIPTION);
