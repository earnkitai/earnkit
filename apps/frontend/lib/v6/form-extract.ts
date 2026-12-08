/**
 * v3.9.5 (#159): a live form's fields, read from the form page's own HTML. Pure: `(html, url)` in, fields or the reason
 * none could be read out. Nothing on the page is run or followed; it is untrusted data, cleaned and capped here.
 *
 * Hosts, each confirmed on a real public page (fixtures/forms/):
 * - Fillout (`form.fillout.com/t/<id>`): `__NEXT_DATA__` `props.pageProps.flowSnapshot.template.steps`, in step order
 *   from `firstStep` along each step's button (default, then branches); options fall back to
 *   `formMetadata.widgetOptions`.
 * - Tally (`tally.so/r/<id>`): `__NEXT_DATA__` `props.pageProps.blocks`: a TITLE block, its LABEL (the description),
 *   then the input block, or the option blocks of one `groupUuid`.
 * - Google Forms (`docs.google.com/forms/.../viewform`): `FB_PUBLIC_LOAD_DATA_`, items at `[1][1]`, every page.
 * - Typeform (`<x>.typeform.com/to/<id>`): the `form` object of `window.rendererData` (a JS object whose `form` value
 *   is JSON), groups flattened.
 * - Airtable: the shared form page holds no fields (they load by a second request the page makes), so it is never read
 *   as a form: `why` says the form is drawn by JavaScript.
 * - Plain HTML: the `<form>` with the most named visible controls (at least 3, not a sign-up, search or login form).
 *
 * Keys (`keyOf`): the label as snake_case, cut to 40 at a `_`, deduped `_2`, `_3` in form order; the host's own id is
 * `form_id`. Caps: LIVE_FIELDS_MAX fields (the rest counted in `fields_more`), label and description 200, 50 options a
 * field (`options_total` says how many the form has), 120 an option.
 *
 * v3.9.5 review: every scan is linear in the page (B1): HTML is read by one tokenizer (`scanHtml`: indexOf cuts, a tag
 * never closed ends the read, comments, scripts, styles and hidden elements skipped as it goes), the plain HTML path
 * reads at most HTML_MAX of the document, raw labels and options are cut before they are cleaned and each raw text is
 * cleaned once, and the fields past the cap are counted, never cleaned. A control with no visible label is skipped and
 * counted (`fields_skipped`), never named by its `name` (S5); a read that skipped anything is `complete: false` (S6).
 */
import { cleanText } from '../v5/controls';
import { decodeEntities } from '../v5/official-page';
import { formHostName, formIdPath, type FormHostName } from '../v5/submit-hosts';
import type { SubmissionRequirement } from '../v5/program-file';

export type FormHost = FormHostName | 'HTML form';

/** One field of a live form, in the catalog's field shape plus what the host says of it. */
export type LiveField = {
  key: string;
  label: string;
  type: SubmissionRequirement['type'];
  required: boolean;
  options?: string[];
  /** How many options the form has, when more than are listed. */
  options_total?: number;
  max_chars?: number;
  description?: string;
  /** The host's own id for the field (Fillout widget id, Google `entry.<n>`, Tally block group, Typeform ref, the HTML name). */
  form_id?: string;
  /** The host's own type name. */
  host_type?: string;
  /** The page or step it is on. */
  step?: string;
  /** Shown only on some answers (a branch or a show-when rule): never reported missing. */
  conditional?: true;
};

/** Why a form's fields could not be read: a fixed list, said to the agent as is. */
export const FORM_WHY = {
  blocked: 'blocked by a bot check',
  failed: 'did not load',
  timeout: 'timed out',
  offsite: 'redirects to another site',
  none: 'no form link or form on the page',
  script: 'the form is drawn by JavaScript after load',
  parse: 'parse error',
  limit: "today's form reads are used up",
  /** Review S9: the hourly window of the form's host (every owner together) is spent, not this owner's day. */
  busy: 'form reads from that host are busy right now; try later',
  url: 'not a public https page',
} as const;
export type FormWhy = (typeof FORM_WHY)[keyof typeof FORM_WHY];

/**
 * `fields_more`: fields past LIVE_FIELDS_MAX; `fields_skipped`: controls with no label EarnKit could read; `complete`:
 * nothing was skipped or cut (no widget type the reader does not know, no unlabelled control, no option without text,
 * no cap hit). A partial read is never checked for unknown or missing fields.
 */
export type Extracted = { ok: true; host: FormHost; fields: LiveField[]; fields_more?: number; fields_skipped?: number; complete: boolean } | { ok: false; why: FormWhy };

/** The most fields a read keeps (DRAFT_FIELDS_MAX, the most a draft carries). */
export const LIVE_FIELDS_MAX = 60;
export const LABEL_MAX = 200;
export const OPTIONS_MAX = 50;
export const OPTION_MAX = 120;
/** The most of a page the plain HTML reader reads (a form page is far smaller; the rest is never scanned). */
export const HTML_MAX = 600_000;
/** A raw label or option is cut to four times its cap before it is cleaned. */
const RAW_CUT = 4;

/** A field as an extractor finds it, before cleaning, caps and keys. */
type Raw = Omit<LiveField, 'key' | 'options_total'>;

/**
 * Review S10: a word shaped like a link: a URI scheme with something after it, `www.`, a dotted name followed by a path,
 * query, fragment or port, or an IP address. A bare dotted name ("Node.js", "evil.com") is text. Review round 2 (SF3):
 * anywhere inside the word, not only at its start: `://` (or a full-width colon or slashes), `//host.tld`, a known
 * scheme, `www.`, a dotted name with a path, or an IP, so a markdown link, `text=https://x`, an arrow or a comma glued
 * to a link, or `https：//x` is dropped whole.
 */
const LINKISH =
  /^[a-z][a-z0-9+.-]*:\S|[:：]\s*[/／]{2}|(?:^|[^\w/])[/／]{2}[\w-]+(?:\.[\w-]+)+|(?:^|[^a-z])(?:https?|ftp|wss?|javascript|vbscript|data|file|mailto|tel)\s*[:：]|www\.|[\w-]+(?:\.[\w-]+)+(?:[/?#]|:\d)|\d{1,3}(?:\.\d{1,3}){3}/i;

/** One HTML token: text, an opening tag with its attributes, or a closing tag. */
type Tok = { kind: 'text'; text: string } | { kind: 'open'; name: string; a: Record<string, string> } | { kind: 'close'; name: string };
/** Elements whose content is never visible text, skipped to their close. */
const RAW_TEXT = new Set(['script', 'style', 'template', 'noscript']);
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const isSpace = (c: number) => c === 32 || (c >= 9 && c <= 13);

/** An HTML tag's attributes, lower-case names, values entity-decoded; a bare attribute reads ''; first one wins. Linear. Pure. */
function attrsOf(s: string): Record<string, string> {
  const out: Record<string, string> = Object.create(null) as Record<string, string>;
  const n = s.length;
  let i = 0;
  while (i < n) {
    while (i < n && (isSpace(s.charCodeAt(i)) || s[i] === '/')) i++;
    let j = i;
    while (j < n && !isSpace(s.charCodeAt(j)) && s[j] !== '=' && s[j] !== '/' && s[j] !== '>') j++;
    if (j === i) {
      i++;
      continue;
    }
    const name = s.slice(i, j).toLowerCase();
    i = j;
    while (i < n && isSpace(s.charCodeAt(i))) i++;
    let value = '';
    if (s[i] === '=') {
      i++;
      while (i < n && isSpace(s.charCodeAt(i))) i++;
      const q = s[i];
      if (q === '"' || q === "'") {
        const e = s.indexOf(q, i + 1);
        value = s.slice(i + 1, e < 0 ? n : e);
        i = e < 0 ? n : e + 1;
      } else {
        let e = i;
        while (e < n && !isSpace(s.charCodeAt(e))) e++;
        value = s.slice(i, e);
        i = e;
      }
    }
    if (!(name in out)) out[name] = value.includes('&') ? decodeEntities(value) : value;
  }
  return out;
}

/** Whether a tag's attributes hide it (as safe-fetch's `hidesElement`): `hidden`, `aria-hidden`, display none or visibility hidden. */
const hides = (a: Record<string, string>): boolean =>
  'hidden' in a || a['aria-hidden'] === 'true' || /display\s*:\s*none|visibility\s*:\s*hidden/i.test(a.style ?? '');

/**
 * Review B1: the page as tokens, in one forward pass. Comments, `<!...>` and `<?...>`, script, style, template and
 * noscript bodies are skipped; an element whose attributes hide it is skipped with everything inside it (same-name
 * nesting counted); a `<` that starts no tag is text; a tag, comment or raw-text element never closed ends the read
 * (as `visibleText` drops what is left open). Every cut is an indexOf or a scan that never goes back. Pure.
 */
function scanHtml(html: string, emit: (t: Tok) => void): void {
  const n = html.length;
  let lower: string | null = null;
  let hidden: { name: string; depth: number } | null = null;
  let text = '';
  const flush = () => {
    if (text && !hidden) emit({ kind: 'text', text });
    text = '';
  };
  let i = 0;
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt < 0) {
      text += html.slice(i);
      break;
    }
    text += html.slice(i, lt);
    const next = html[lt + 1];
    if (next === '!' || next === '?') {
      const isComment = html.startsWith('<!--', lt);
      const e = isComment ? html.indexOf('-->', lt + 4) : html.indexOf('>', lt + 2);
      if (e < 0) break;
      i = e + (isComment ? 3 : 1);
      continue;
    }
    const close = next === '/';
    const at = lt + (close ? 2 : 1);
    let k = at;
    while (k < n && k - at < 64 && /[\w:-]/.test(html[k]) && (k > at || /[a-z]/i.test(html[k]))) k++;
    if (k === at) {
      text += '<';
      i = lt + 1;
      continue;
    }
    const name = html.slice(at, k).toLowerCase();
    // The tag's end: the first `>` outside a quoted value.
    let end = -1;
    while (k < n) {
      const c = html[k];
      if (c === '>') {
        end = k;
        break;
      }
      if (c === '"' || c === "'") {
        const q = html.indexOf(c, k + 1);
        if (q < 0) break;
        k = q + 1;
      } else k++;
    }
    if (end < 0) break;
    const rest = html.slice(at + name.length, end);
    i = end + 1;
    flush();
    if (close) {
      if (hidden) {
        if (name === hidden.name && --hidden.depth === 0) hidden = null;
      } else emit({ kind: 'close', name });
      continue;
    }
    if (RAW_TEXT.has(name)) {
      lower ??= html.toLowerCase();
      const e = lower.indexOf(`</${name}`, i);
      const g = e < 0 ? -1 : html.indexOf('>', e);
      if (g < 0) break;
      i = g + 1;
      continue;
    }
    const selfClose = rest.trimEnd().endsWith('/') || VOID.has(name);
    if (hidden) {
      if (name === hidden.name && !selfClose) hidden.depth++;
      continue;
    }
    const a = attrsOf(rest);
    if (hides(a)) {
      if (!selfClose) hidden = { name, depth: 1 };
      continue;
    }
    emit({ kind: 'open', name, a });
  }
  flush();
}

/** Tags that end a line where a browser draws them inline ("$<span>10,000</span>" reads "$10,000"). */
const INLINE = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'cite', 'code', 'data', 'dfn', 'em', 'font', 'i', 'kbd', 'mark', 'q', 's', 'samp', 'small', 'span', 'strong', 'sub', 'sup', 'time', 'u', 'var']);

/** A bit of HTML as its visible text: tags out (inline ones joined, others a space), entities decoded. Linear. Pure. */
function textOf(html: string): string {
  if (!/[<&]/.test(html)) return html;
  let out = '';
  scanHtml(html, (t) => {
    if (t.kind === 'text') out += t.text;
    else if (!INLINE.has(t.name)) out += ' ';
  });
  return decodeEntities(out);
}

/**
 * A label, description or option as the reply carries it: cut to RAW_CUT times its cap, tags stripped and entities
 * decoded (`textOf`), control, format and bidi characters out (`cleanText`), and any word shaped like a link, a URI
 * scheme or an IP address dropped (`LINKISH`), so a page cannot hand the agent a link through a label. Pure.
 */
export function cleanLabel(raw: string, max = LABEL_MAX): string {
  const words = cleanText(textOf(raw.slice(0, RAW_CUT * max * 4)), RAW_CUT * max).split(' ').filter((w) => !LINKISH.test(w.replace(/^[("'“‘[]+|[)"'”’\].,;:!?]+$/g, '')));
  // A trailing colon or required-asterisk is the form's styling, not the question.
  return cleanText(words.join(' '), max).replace(/[\s:*]+$/, '');
}

/** A field's key: its label as snake_case (accents folded), cut to 40 at a `_`; `field` when nothing is left. Pure. */
export function keyOf(label: string): string {
  const slug = label.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (!slug) return 'field';
  if (slug.length <= 40) return slug;
  const cut = slug.slice(0, 41).lastIndexOf('_');
  return slug.slice(0, cut > 10 ? cut : 40).replace(/_+$/, '');
}

/**
 * The raw fields cleaned, capped and keyed. A label left empty skips the field (counted in `fields_skipped`); past
 * LIVE_FIELDS_MAX fields and OPTIONS_MAX options a field the rest are counted, never cleaned; each raw text is cleaned
 * once (one label wrapping many controls). `incomplete`: the extractor skipped something. Linear. Pure.
 */
function finish(host: FormHost, raws: Raw[], incomplete = false): Extracted {
  const out: LiveField[] = [];
  const seen = new Map<string, number>();
  const memo = new Map<string, string>();
  const clean = (raw: string, max: number) => {
    const k = `${max}:${raw}`;
    let v = memo.get(k);
    if (v === undefined) memo.set(k, (v = cleanLabel(raw, max)));
    return v;
  };
  let more = 0;
  let skipped = 0;
  let partial = incomplete;
  for (const r of raws) {
    if (out.length >= LIVE_FIELDS_MAX) {
      if (r.label.trim()) more++;
      else skipped++;
      continue;
    }
    const label = clean(r.label, LABEL_MAX);
    if (!label) {
      skipped++;
      continue;
    }
    // Options: the first OPTIONS_MAX distinct ones cleaned; the rest counted by their raw text.
    const kept = new Set<string>();
    const rest = new Set<string>();
    for (const o of r.options ?? []) {
      if (kept.size >= OPTIONS_MAX) {
        if (!kept.has(o)) rest.add(o.trim());
        continue;
      }
      const c = clean(o, OPTION_MAX);
      if (c) kept.add(c);
      else partial = true;
    }
    const options = [...kept];
    const total = options.length + rest.size;
    const description = r.description ? clean(r.description, LABEL_MAX) : '';
    const base = keyOf(label);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    // A choice whose options were all dropped is read as text: no option is ever invented.
    const type = (r.type === 'choice' || r.type === 'multi_choice') && options.length === 0 ? 'text' : r.type;
    out.push({
      key: n === 1 ? base : `${base}_${n}`, label, type, required: r.required,
      ...(options.length > 0 && (type === 'choice' || type === 'multi_choice') ? { options } : {}),
      ...(total > OPTIONS_MAX ? { options_total: total } : {}),
      ...(r.max_chars !== undefined && Number.isInteger(r.max_chars) && r.max_chars > 0 ? { max_chars: r.max_chars } : {}),
      ...(description ? { description } : {}),
      ...(r.form_id ? { form_id: cleanText(r.form_id, 80) } : {}),
      ...(r.host_type ? { host_type: cleanText(r.host_type, 40) } : {}),
      ...(r.step ? { step: cleanText(r.step, 40) } : {}),
      ...(r.conditional ? { conditional: true as const } : {}),
    });
  }
  if (out.length === 0) return { ok: false, why: FORM_WHY.none };
  return {
    ok: true, host, fields: out, ...(more > 0 ? { fields_more: more } : {}), ...(skipped > 0 ? { fields_skipped: skipped } : {}),
    complete: !partial && more === 0 && skipped === 0,
  };
}

/** The body of the first `<script id="__NEXT_DATA__">`, by indexOf cuts only (review B1); null when there is none. Pure. */
function nextDataText(html: string): string | null {
  const lower = html.toLowerCase();
  let from = 0;
  for (;;) {
    const s = lower.indexOf('<script', from);
    if (s < 0) return null;
    const gt = html.indexOf('>', s);
    if (gt < 0) return null;
    const close = lower.indexOf('</script', gt);
    if (/\bid\s*=\s*["']?__NEXT_DATA__\b/.test(html.slice(s, gt))) return html.slice(gt + 1, close < 0 ? html.length : close);
    if (close < 0) return null;
    from = close + 8;
  }
}

/** The page's `__NEXT_DATA__` JSON: the object, null when the page has none, 'parse' when it does not parse. */
function nextData(html: string): Record<string, unknown> | null | 'parse' {
  const text = nextDataText(html);
  if (text === null) return null;
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : 'parse';
  } catch {
    return 'parse';
  }
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
/** A Fillout `{ logic: { value } }` value. */
const logicValue = (v: unknown): string => str(obj(obj(v).logic).value);
/** A Fillout condition that holds a rule (`{ logic: { and: [...] } }` with anything in it). */
const hasCondition = (v: unknown): boolean => Object.values(obj(obj(v).logic)).some((x) => (Array.isArray(x) ? x.length > 0 : x !== undefined && x !== null && x !== true));

const FILLOUT_TYPES: Record<string, SubmissionRequirement['type']> = {
  ShortAnswer: 'text', LongAnswer: 'text', PhoneNumber: 'text', NumberInput: 'text', DatePicker: 'text', DateTimePicker: 'text', TimePicker: 'text',
  Address: 'text', CurrencyInput: 'text', Slider: 'text', StarRating: 'text', OpinionScale: 'text', Checkbox: 'text',
  EmailInput: 'email', URLInput: 'url',
  MultipleChoice: 'choice', Dropdown: 'choice',
  Checkboxes: 'multi_choice', MultiSelect: 'multi_choice',
  FileUpload: 'file',
};
/** Fillout widgets that show text or move the form on, never an answer. Any other unknown type makes the read partial. */
const FILLOUT_SHOWN = new Set(['Button', 'Paragraph', 'ThankYou', 'Heading', 'Title', 'Image', 'Divider', 'Spacer', 'Video', 'Html', 'Embed']);

/** Fillout: every input widget of every step, in the order a builder meets them. */
function fillout(data: Obj): Extracted {
  const pp = obj(obj(data.props).pageProps);
  const template = obj(obj(pp.flowSnapshot).template);
  const steps = obj(template.steps);
  if (Object.keys(steps).length === 0) return { ok: false, why: FORM_WHY.script };
  const widgetOptions = obj(obj(pp.formMetadata).widgetOptions);
  const buttonOf = (s: Obj) => Object.values(obj(obj(s.template).widgets)).map(obj).find((w) => w.type === 'Button');
  const order = new Set<string>();
  const branched = new Set<string>();
  // Steps in the order a builder meets them: the default path first, then each branch; once each. Depth first with an
  // explicit stack (review B1: a Set, no recursion, so a long chain of steps neither scans nor overflows).
  const visit = (first: string, firstAfter: boolean) => {
    const stack: [string, boolean][] = [[first, firstAfter]];
    while (stack.length > 0) {
      const [id, after] = stack.pop()!;
      if (!Object.hasOwn(steps, id) || order.has(id)) continue;
      order.add(id);
      if (after) branched.add(id);
      const next = obj(obj(obj(buttonOf(obj(steps[id]))).template).nextStep);
      const branches = arr(next.branches).map((b) => str(obj(b).stepId)).filter(Boolean);
      const onward = after || branches.length > 0;
      for (let k = branches.length - 1; k >= 0; k--) stack.push([branches[k], true]);
      if (str(next.defaultNextStep)) stack.push([str(next.defaultNextStep), onward]);
    }
  };
  visit(str(template.firstStep), false);
  for (const id of Object.keys(steps)) visit(id, true);
  const raws: Raw[] = [];
  let partial = false;
  for (const id of order) {
    const step = obj(steps[id]);
    if (step.type === 'ending') continue;
    const widgets = Object.entries(obj(obj(step.template).widgets)).map(([wid, w]) => ({ wid, w: obj(w) }));
    widgets.sort((a, b) => (Number(obj(a.w.position).row) || 0) - (Number(obj(b.w.position).row) || 0) || (Number(obj(a.w.position).column) || 0) - (Number(obj(b.w.position).column) || 0));
    for (const { wid, w } of widgets) {
      const type = FILLOUT_TYPES[str(w.type)];
      const t = obj(w.template);
      if (t.alwaysHide === true) continue;
      if (!type) {
        if (!FILLOUT_SHOWN.has(str(w.type))) partial = true;
        continue;
      }
      const own = arr(obj(t.options).staticOptions).map((o) => logicValue(obj(o).label)).filter(Boolean);
      const options = own.length > 0 ? own : arr(obj(widgetOptions[id])[wid]).map((o) => str(obj(o).label)).filter(Boolean);
      const max = Number(logicValue(t.maxLength));
      raws.push({
        label: logicValue(t.label), type, required: obj(t.required).logic === true,
        ...(options.length > 0 ? { options } : {}),
        ...(Number.isInteger(max) && max > 0 ? { max_chars: max } : {}),
        ...(logicValue(t.caption) ? { description: logicValue(t.caption) } : {}),
        form_id: wid, host_type: str(w.type), step: str(step.name) || id,
        ...(branched.has(id) || hasCondition(t.showOrHideCondition) || hasCondition(t.condition) ? { conditional: true as const } : {}),
      });
    }
  }
  return finish('Fillout', raws, partial);
}

/** How deep a Tally `safeHTMLSchema` is read (review round 2, SF5: like the Typeform group walk, a cap, never a throw). */
const TALLY_TEXT_DEPTH = 16;

/**
 * A Tally `safeHTMLSchema` (`[[text, marks], ...]`, nested) as its text; `deep` when nesting past TALLY_TEXT_DEPTH was
 * left unread (the read is then partial).
 */
function tallyText(schema: unknown): { text: string; deep: boolean } {
  const parts: string[] = [];
  let deep = false;
  const walk = (v: unknown, depth: number) => {
    if (typeof v === 'string') parts.push(v);
    else if (Array.isArray(v)) {
      if (depth >= TALLY_TEXT_DEPTH) {
        deep = true;
        return;
      }
      // [text, marks]: the marks are [['tag', 'span'], ...], never text.
      if (typeof v[0] === 'string' && (v.length === 1 || Array.isArray(v[1]))) parts.push(v[0]);
      else for (const x of v) walk(x, depth + 1);
    }
  };
  walk(schema, 0);
  return { text: parts.join(''), deep };
}

const TALLY_INPUTS: Record<string, SubmissionRequirement['type']> = {
  INPUT_TEXT: 'text', TEXTAREA: 'text', INPUT_NUMBER: 'text', INPUT_PHONE_NUMBER: 'text', INPUT_DATE: 'text', INPUT_TIME: 'text',
  LINEAR_SCALE: 'text', RATING: 'text', SIGNATURE: 'text', INPUT_EMAIL: 'email', INPUT_LINK: 'url', FILE_UPLOAD: 'file',
};
const TALLY_OPTIONS: Record<string, SubmissionRequirement['type']> = {
  MULTIPLE_CHOICE_OPTION: 'choice', DROPDOWN_OPTION: 'choice', CHECKBOX: 'multi_choice', MULTI_SELECT_OPTION: 'multi_choice', RANKING_OPTION: 'multi_choice',
};
/** Tally blocks that show text, structure the form or hold its logic; any other unknown block makes the read partial. */
const TALLY_SHOWN = new Set(['FORM_TITLE', 'TEXT', 'HEADING_1', 'HEADING_2', 'HEADING_3', 'DIVIDER', 'IMAGE', 'EMBED', 'VIDEO', 'CONDITIONAL_LOGIC', 'CALCULATED_FIELDS', 'HIDDEN_FIELDS', 'THANK_YOU_PAGE']);

/** Tally: each question (a TITLE, its LABEL) and the input or option group after it, page by page. */
function tally(data: Obj): Extracted {
  const blocks = arr(obj(obj(data.props).pageProps).blocks).map(obj);
  if (blocks.length === 0) return { ok: false, why: FORM_WHY.script };
  const raws: Raw[] = [];
  let title: { text: string; hidden: boolean } | null = null;
  let description = '';
  let page = 1;
  let group: { raw: Raw; id: string } | null = null;
  let partial = false;
  for (const b of blocks) {
    const type = str(b.type);
    const p = obj(b.payload);
    const gid = str(b.groupUuid);
    if (group && (gid !== group.id || !TALLY_OPTIONS[type])) group = null;
    if (type === 'PAGE_BREAK') {
      if (p.isThankYouPage === true) break;
      page++;
      title = null;
      continue;
    }
    if (type === 'TITLE') {
      const t = tallyText(p.safeHTMLSchema);
      if (t.deep) partial = true;
      title = { text: t.text, hidden: p.isHidden === true };
      description = '';
      continue;
    }
    if (type === 'LABEL' && title) {
      const t = tallyText(p.safeHTMLSchema);
      if (t.deep) partial = true;
      description = t.text;
      continue;
    }
    const input = TALLY_INPUTS[type];
    const choice = TALLY_OPTIONS[type];
    if (!input && !choice) {
      if (!TALLY_SHOWN.has(type)) partial = true;
      continue;
    }
    if (choice && group) {
      group.raw.options!.push(str(p.text));
      continue;
    }
    const label = title?.text || str(p.name);
    const max = Number(p.maxCharacters);
    const raw: Raw = {
      label, type: choice ? (type === 'MULTIPLE_CHOICE_OPTION' && p.allowMultiple === true ? 'multi_choice' : choice) : input!,
      required: p.isRequired === true,
      ...(choice ? { options: [str(p.text)] } : {}),
      ...(!choice && p.hasMaxCharacters !== false && Number.isInteger(max) && max > 0 ? { max_chars: max } : {}),
      ...(description ? { description } : {}),
      form_id: gid, host_type: str(b.groupType) || type, step: `page ${page}`,
      ...(title?.hidden || p.isHidden === true ? { conditional: true as const } : {}),
    };
    raws.push(raw);
    if (choice) group = { raw, id: gid };
    title = null;
    description = '';
  }
  return finish('Tally', raws, partial);
}

/** Google Forms item types read as fields (6 text, 8 section, 11 image, 12 video and 7 grids are not fields). */
const GOOGLE_TYPES: Record<number, { type: SubmissionRequirement['type']; name: string }> = {
  0: { type: 'text', name: 'short answer' }, 1: { type: 'text', name: 'paragraph' }, 2: { type: 'choice', name: 'multiple choice' },
  3: { type: 'choice', name: 'dropdown' }, 4: { type: 'multi_choice', name: 'checkboxes' }, 5: { type: 'choice', name: 'linear scale' },
  9: { type: 'text', name: 'date' }, 10: { type: 'text', name: 'time' }, 13: { type: 'file', name: 'file upload' },
};

/** Google Forms item types that show text or media, never an answer (8, a section, is counted apart). */
const GOOGLE_SHOWN = new Set([6, 11, 12]);

/** Google Forms: `FB_PUBLIC_LOAD_DATA_`'s items, every section. Cut by indexOf from the first one only (review B1). */
function google(html: string): Extracted {
  const at = html.indexOf('FB_PUBLIC_LOAD_DATA_');
  const eq = at < 0 ? -1 : html.indexOf('=', at);
  if (eq < 0 || !/^\s*$/.test(html.slice(at + 'FB_PUBLIC_LOAD_DATA_'.length, eq))) return { ok: false, why: FORM_WHY.script };
  const close = html.toLowerCase().indexOf('</script', eq);
  const body = html.slice(eq + 1, close < 0 ? html.length : close).trim().replace(/;$/, '');
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return { ok: false, why: FORM_WHY.parse };
  }
  const items = arr(arr(arr(data)[1])[1]);
  const raws: Raw[] = [];
  let section = 1;
  let partial = false;
  for (const it of items.map(arr)) {
    const code = Number(it[3]);
    if (code === 8) {
      section++;
      continue;
    }
    const t = GOOGLE_TYPES[code];
    const answer = arr(arr(it[4])[0]);
    if (!t || answer.length === 0) {
      if (!GOOGLE_SHOWN.has(code)) partial = true;
      continue;
    }
    const options = arr(answer[1]).map((o) => str(arr(o)[0])).filter(Boolean);
    raws.push({
      label: str(it[1]), type: t.type, required: answer[2] === 1,
      ...(options.length > 0 ? { options } : {}),
      ...(str(it[2]) ? { description: str(it[2]) } : {}),
      form_id: `entry.${str(answer[0])}`, host_type: t.name, step: `section ${section}`,
    });
  }
  return finish('Google Forms', raws, partial);
}

/** The JSON object that starts at `from` (balanced braces, strings skipped), or null. Pure. */
function objectAt(s: string, from: number): string | null {
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let k = from; k < s.length; k++) {
    const c = s[k];
    if (quoted) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return s.slice(from, k + 1);
  }
  return null;
}

const TYPEFORM_TYPES: Record<string, SubmissionRequirement['type']> = {
  short_text: 'text', long_text: 'text', phone_number: 'text', number: 'text', date: 'text', opinion_scale: 'text', rating: 'text',
  nps: 'text', legal: 'text', yes_no: 'choice', email: 'email', website: 'url', multiple_choice: 'choice', dropdown: 'choice',
  picture_choice: 'choice', ranking: 'multi_choice', file_upload: 'file',
};
/** Typeform fields that show text, never an answer; any other unknown type (calendly, payment, matrix...) makes the read partial. */
const TYPEFORM_SHOWN = new Set(['statement', 'thankyou_screen', 'welcome_screen']);

/** Typeform: the `form` of `window.rendererData`, its groups flattened; a field a non-`always` jump leads to is conditional. */
function typeform(html: string): Extracted {
  const at = html.indexOf('window.rendererData');
  const m = at < 0 ? null : /\bform\s*:\s*\{/.exec(html.slice(at));
  if (!m) return { ok: false, why: FORM_WHY.script };
  const text = objectAt(html, at + m.index + m[0].length - 1);
  let form: Obj;
  try {
    form = obj(JSON.parse(text ?? ''));
  } catch {
    return { ok: false, why: FORM_WHY.parse };
  }
  // Review S5: a yes/no field's options are the form's own words for them, when the page holds them; else none.
  const messages = { ...obj(form.messages) };
  const yesNo = [str(messages['label.yes.default']), str(messages['label.no.default'])];
  const jumpedTo = new Set<string>();
  for (const l of arr(form.logic).map(obj))
    for (const a of arr(l.actions).map(obj)) {
      const to = obj(obj(a.details).to);
      if (to.type === 'field' && obj(a.condition).op !== 'always') jumpedTo.add(str(to.value));
    }
  const raws: Raw[] = [];
  let partial = false;
  const walk = (fields: unknown[], depth: number) => {
    for (const f of fields.map(obj)) {
      const kind = str(f.type);
      const props = obj(f.properties);
      if (kind === 'group' || kind === 'inline_group') {
        if (depth < 8) walk(arr(props.fields), depth + 1);
        else partial = true;
        continue;
      }
      const type = kind === 'multiple_choice' && props.allow_multiple_selection === true ? 'multi_choice' : TYPEFORM_TYPES[kind];
      if (!type) {
        if (!TYPEFORM_SHOWN.has(kind)) partial = true;
        continue;
      }
      const options = kind === 'yes_no' ? (yesNo.every(Boolean) ? yesNo : []) : arr(props.choices).map((c) => str(obj(c).label)).filter(Boolean);
      const v = obj(f.validations);
      const max = Number(v.max_length);
      raws.push({
        label: str(f.title), type, required: v.required === true,
        ...(options.length > 0 ? { options } : {}),
        ...(Number.isInteger(max) && max > 0 ? { max_chars: max } : {}),
        ...(str(props.description) ? { description: str(props.description) } : {}),
        form_id: str(f.ref) || str(f.id), host_type: kind,
        ...(jumpedTo.has(str(f.ref)) ? { conditional: true as const } : {}),
      });
    }
  };
  walk(arr(form.fields), 0);
  return finish('Typeform', raws, partial);
}

type Control = { tag: 'input' | 'textarea' | 'select'; a: Record<string, string>; wrap?: number; legend?: number; options: string[] };
const SKIPPED_INPUTS = new Set(['hidden', 'submit', 'button', 'reset', 'image']);

/** One `<form>` as `htmlForm` reads it, built token by token. */
type FormRead = {
  a: Record<string, string>; controls: Control[]; labels: string[]; legends: string[]; forId: Map<string, number>;
  label: { i: number; for?: string } | null; legend: number | null; fieldsetLegend?: number; select: Control | null;
  option: string | null; placeholder: boolean; textarea: boolean;
};
const newForm = (a: Record<string, string>): FormRead => ({
  a, controls: [], labels: [], legends: [], forId: new Map(), label: null, legend: null, select: null, option: null, placeholder: false, textarea: false,
});
/** Appends visible text to a raw label, legend or option, cut at RAW_CUT times its cap (review B1: cut before cleaning). */
const append = (cur: string, text: string, max: number) => (cur.length >= RAW_CUT * max ? cur : cur + text.slice(0, RAW_CUT * max - cur.length));

/** One token into the form it is inside: the controls, the label that wraps or names each, its fieldset's legend. */
function feed(f: FormRead, t: Tok): void {
  if (t.kind === 'text') {
    if (f.textarea) return;
    if (f.option !== null) f.option = append(f.option, t.text, OPTION_MAX);
    else if (f.legend !== null) f.legends[f.legend] = append(f.legends[f.legend], t.text, LABEL_MAX);
    else if (f.label) f.labels[f.label.i] = append(f.labels[f.label.i], t.text, LABEL_MAX);
    return;
  }
  const name = t.name;
  if (t.kind === 'close') {
    if (name === 'label' && f.label) {
      if (f.label.for && !f.forId.has(f.label.for)) f.forId.set(f.label.for, f.label.i);
      f.label = null;
    } else if (name === 'legend') f.legend = null;
    else if (name === 'fieldset') f.fieldsetLegend = undefined;
    else if (name === 'option' && f.option !== null && f.select) {
      if (!f.placeholder) f.select.options.push(f.option);
      f.option = null;
    } else if (name === 'select') f.select = null;
    else if (name === 'textarea') f.textarea = false;
    return;
  }
  const a = t.a;
  if (name === 'label') {
    f.labels.push('');
    f.label = { i: f.labels.length - 1, ...(a.for ? { for: a.for } : {}) };
  } else if (name === 'legend') {
    f.legends.push('');
    f.legend = f.legends.length - 1;
    f.fieldsetLegend = f.legend;
  } else if (name === 'input' || name === 'textarea' || name === 'select') {
    const c: Control = { tag: name, a, options: [], ...(f.label ? { wrap: f.label.i } : {}), ...(f.fieldsetLegend !== undefined ? { legend: f.fieldsetLegend } : {}) };
    f.controls.push(c);
    if (name === 'select') f.select = c;
    if (name === 'textarea') f.textarea = true;
  } else if (name === 'option' && f.select) {
    // An option left open ends at the next one, as a browser reads it.
    if (f.option !== null && !f.placeholder) f.select.options.push(f.option);
    f.option = '';
    f.placeholder = 'value' in a && a.value === '';
  }
}

/** Review S4: a form whose action or role says it is a sign-up, search or login form is never the program's form. */
const NOT_AN_APPLICATION = /\b(?:subscri(?:be|ption)|newsletter|search|log-?in|sign-?in)\b/i;
/** A control that alone makes a sign-up or search form: an email, a name, a search box, a password. */
const TRIVIAL_LABEL = /^(?:(?:first|last|full|your|sur|given|family)[\s_-]?)?name$|^(?:your\s+)?e-?mail(?:[\s_-]?address)?$|^(?:search|q|query|keywords?)$/i;
const trivial = (r: Raw, name: string) => {
  const own = r.label.replace(/[\s:*]+$/, '').trim();
  return ['email', 'search', 'password'].includes(r.host_type ?? '') || TRIVIAL_LABEL.test(own) || (!own && TRIVIAL_LABEL.test(name));
};

/** One form's fields (raw), or null when it is no application form (S4). Linear in its controls. */
function formFields(f: FormRead): { raws: Raw[]; partial: boolean } | null {
  if (NOT_AN_APPLICATION.test(`${f.a.action ?? ''} ${f.a.id ?? ''} ${f.a.name ?? ''}`) || (f.a.role ?? '').toLowerCase() === 'search') return null;
  const named = f.controls.filter((c) => c.a.name && !(c.tag === 'input' && SKIPPED_INPUTS.has((c.a.type ?? 'text').toLowerCase())));
  if (named.some((c) => (c.a.type ?? '').toLowerCase() === 'password')) return null;
  const labelOf = (c: Control) => (c.a.id && f.forId.has(c.a.id) ? f.labels[f.forId.get(c.a.id)!] : '') || (c.wrap !== undefined ? f.labels[c.wrap] : '');
  // Radio and checkbox groups by name, built once (review B1: no per-control filter).
  const groups = new Map<string, Control[]>();
  for (const c of named) {
    const kind = (c.a.type ?? 'text').toLowerCase();
    if (c.tag !== 'input' || (kind !== 'radio' && kind !== 'checkbox')) continue;
    const key = `${kind}:${c.a.name}`;
    const g = groups.get(key);
    if (g) g.push(c);
    else groups.set(key, [c]);
  }
  const raws: Raw[] = [];
  const names: string[] = [];
  let partial = false;
  const done = new Set<string>();
  for (const c of named) {
    const kind = (c.a.type ?? 'text').toLowerCase();
    // Review S5: the label a person sees (a label, aria-label or placeholder); never the control's name.
    const own = labelOf(c) || c.a['aria-label'] || c.a.placeholder || '';
    const required = 'required' in c.a || c.a['aria-required'] === 'true';
    if (c.tag === 'input' && (kind === 'radio' || kind === 'checkbox')) {
      const key = `${kind}:${c.a.name}`;
      if (done.has(key)) continue;
      done.add(key);
      const group = groups.get(key)!;
      const legend = c.legend !== undefined ? f.legends[c.legend] : '';
      names.push(c.a.name);
      // A lone checkbox is a yes/no statement: its own label, no options invented.
      if (group.length === 1 && kind === 'checkbox') {
        raws.push({ label: own, type: 'text', required, form_id: c.a.name, host_type: 'checkbox' });
        continue;
      }
      // Each option is the text a person sees beside it, never its value; one with none makes the read partial.
      const options = group.map(labelOf);
      if (options.some((o) => !o.trim())) partial = true;
      raws.push({ label: legend || c.a['aria-label'] || '', type: kind === 'radio' ? 'choice' : 'multi_choice', required: group.some((x) => 'required' in x.a), options: options.filter((o) => o.trim()), form_id: c.a.name, host_type: kind });
      continue;
    }
    const type: SubmissionRequirement['type'] = c.tag === 'select' ? ('multiple' in c.a ? 'multi_choice' : 'choice') : c.tag === 'textarea' ? 'text' : kind === 'email' ? 'email' : kind === 'url' ? 'url' : kind === 'file' ? 'file' : 'text';
    const max = Number(c.a.maxlength);
    names.push(c.a.name);
    raws.push({ label: own, type, required, ...(c.options.length > 0 ? { options: c.options } : {}), ...(Number.isInteger(max) && max > 0 ? { max_chars: max } : {}), form_id: c.a.name, host_type: c.tag === 'input' ? kind : c.tag });
  }
  // Review S4: at least 3 fields, and at least one that is more than an email, a name, a search box or a password.
  if (raws.length < 3 || raws.every((r, k) => trivial(r, names[k]))) return null;
  return { raws, partial };
}

/**
 * Plain HTML: the page's application `<form>` with the most named visible controls (`formFields`), from the first
 * HTML_MAX of the page, read by `scanHtml` in one pass (review B1). Pure.
 */
export function htmlForm(html: string): Extracted {
  const forms: FormRead[] = [];
  let cur: FormRead | null = null;
  scanHtml(html.slice(0, HTML_MAX), (t) => {
    if (t.kind !== 'text' && t.name === 'form') {
      // A form opened inside another is ignored by a browser; its close ends the outer one.
      if (t.kind === 'open' && !cur) forms.push((cur = newForm(t.a)));
      else if (t.kind === 'close') cur = null;
      return;
    }
    if (cur) feed(cur, t);
  });
  let best: { raws: Raw[]; partial: boolean } | null = null;
  for (const f of forms) {
    const read = formFields(f);
    if (read && read.raws.length > (best?.raws.length ?? 0)) best = read;
  }
  return best ? finish('HTML form', best.raws, best.partial) : { ok: false, why: FORM_WHY.none };
}

/**
 * The fields of the form `html` (read from `url`): by the URL's host when it is a form host, else each reader in turn
 * (a Fillout or Tally embed ships its `__NEXT_DATA__`; a Google or Typeform page its data), then a plain `<form>`. Pure.
 */
export function extractForm(html: string, url: string): Extracted {
  const host = URL.canParse(url) ? formHostName(new URL(url).hostname, new URL(url).pathname) : null;
  if (host === 'Airtable') return { ok: false, why: FORM_WHY.script };
  const data = nextData(html);
  if (host === 'Fillout' || host === 'Tally') {
    if (data === 'parse') return { ok: false, why: FORM_WHY.parse };
    if (!data) return { ok: false, why: FORM_WHY.script };
    return host === 'Fillout' ? fillout(data) : tally(data);
  }
  if (host === 'Google Forms') return google(html);
  if (host === 'Typeform') return typeform(html);
  if (data && data !== 'parse') {
    const pp = obj(obj(data.props).pageProps);
    if (pp.flowSnapshot) return fillout(data);
    if (Array.isArray(pp.blocks)) return tally(data);
  }
  if (/FB_PUBLIC_LOAD_DATA_\s*=/.test(html)) return google(html);
  if (/window\.rendererData\s*=/.test(html)) return typeform(html);
  return htmlForm(html);
}

/**
 * The first link on a program's page to a form host (`href`, an `iframe src`, or Tally's `data-tally-src`), absolute,
 * or null. Only a link on the fixed host list is ever returned, so the second read never goes to an arbitrary site.
 * Review S4: read from the page's tokens (`scanHtml`), so a link inside a comment, a script or a hidden element never
 * wins; from the first HTML_MAX of the page. Pure.
 */
export function formLinkOn(html: string, base: string): string | null {
  let found: string | null = null;
  scanHtml(html.slice(0, HTML_MAX), (t) => {
    if (found || t.kind !== 'open') return;
    for (const attr of ['href', 'src', 'data-tally-src']) {
      const raw = (t.a[attr] ?? '').trim();
      if (!raw || !URL.canParse(raw, base)) continue;
      const u = new URL(raw, base);
      if (u.protocol === 'https:' && formHostName(u.hostname, u.pathname)) {
        found = u.href;
        return;
      }
    }
  });
  return found;
}

/** Query parameters that only track a click (review S3): dropped before a read and from the cache key. */
const TRACKING = /^(?:utm_.*|fbclid|gclid|ref)$/i;

/**
 * A form URL as read and cached: https, host lower case, path without a trailing slash, the query kept without its
 * tracking parameters (`TRACKING`; review S3: a form can need its query), no fragment. Pure.
 */
export function normalFormUrl(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const u = new URL(url);
  if (u.protocol !== 'https:') return null;
  const q = new URLSearchParams([...u.searchParams].filter(([k]) => !TRACKING.test(k))).toString();
  return `https://${u.hostname.toLowerCase().replace(/\.+$/, '')}${u.pathname.replace(/\/+$/, '')}${q ? `?${q}` : ''}`;
}

/**
 * A form URL as a reply shows it: `normalFormUrl` without the query, which is never echoed. Review round 2 (SF4): a
 * form host's URL is shown as its origin and id path only (`formIdPath`), never anything a page put after the id. Pure.
 */
export function shownFormUrl(url: string): string {
  const u = URL.canParse(url) ? new URL(url) : null;
  const id = u ? formIdPath(u.hostname, u.pathname) : null;
  return u && id ? `${u.origin}${id}` : url.replace(/[?#].*$/, '');
}
