import { INTRO_PRICE } from './intro-terms';
import { ESCROW_ADDRESS, ESCROW_BASESCAN } from './site';

/**
 * Terms and Privacy while intros are on (introsOn). Every line is something the code does, and nothing here was checked by a lawyer:
 * change it together with lib/intros. While intros are off, the pages keep their own words.
 */
type Section = { title: string; p: string[] };
const PRICE = `$${INTRO_PRICE}`;
export const INTROS_UPDATED = 'Last updated 30 December 2026';
const ASK_US = 'DM [@EarnKitAI](https://x.com/EarnKitAI) on X';

export const TERMS: Section[] = [
  {
    title: 'What EarnKit is',
    p: [
      'EarnKit introduces founders to people who may want what they build. It also lets founders book creators on X for posts, videos, quote posts and podcast mentions, at prices the creators set.',
      'What the two of you talk about, agree on or buy from each other is between you. EarnKit is not part of it.',
    ],
  },
  {
    title: 'Intros',
    p: [
      "Asking is free. We look for someone who fits what you told us, and ask them before we introduce you. We can't promise that we'll find someone, or when.",
      'Nobody is promised a customer. Someone who says yes has agreed to meet you, and to nothing more.',
      'They have 7 days to answer, and you then have 7 days to pay. If either runs out, the intro closes and nothing is charged.',
      'Tell us the truth about who you are and what you build, and use your own email address and website. We can decide not to introduce someone.',
      "If you're introduced, use the other person's name and address to meet them. Please don't add them to a list or pass them on.",
    ],
  },
  {
    title: 'What an intro costs, and getting it back',
    p: [
      `A meeting is ${PRICE}. The founder who asked pays it by card, in US dollars, on a page run by Stripe, and only after the other person said yes. It's free for the person they meet.`,
      `You get all of it back if they're not the right person and you tell us before we introduce you. You also get all of it back if we introduced you and the two of you didn't meet. We ask the other person about that first, and they have 3 days to answer.`,
      "Your first refund goes out without us having a look: right away if they're not the right person, and if you didn't meet, once the other person says so too or hasn't answered in 3 days. If they say you did meet, or we can't ask them, we have a look and decide. We also have a look at any later refund before we approve it.",
      "If the other person stops our emails before we could introduce you, you can have all of it back, and that doesn't count as your first refund. If a payment comes after the intro closed, or twice, we send that payment back.",
      'Refunds go to the card you paid with. Banks usually take 5 to 10 business days.',
      'Once you tell us that you two met, the payment is final.',
    ],
  },
  {
    title: 'What each side sees, and when',
    p: [
      "Before they answer, the person we ask sees the founder's name, photo, website and X handle, which one they are and what they build.",
      "Before paying, the founder sees what that person does and the size of their team. If they told us they need what the founder builds, the founder also sees that, and when they're choosing. The name, photo, website and X handle show once the founder has paid, and stop showing when the money goes back.",
      "If someone says no or doesn't answer, the founder doesn't learn who it was.",
      'When the founder asks us to introduce them, one email goes to both, so each has the other\'s email address.',
    ],
  },
  {
    title: 'Paid posts',
    p: [
      `The money for a post is never held by EarnKit. It is paid in USDC on Base and runs through an audited escrow contract ([${ESCROW_ADDRESS}](${ESCROW_BASESCAN})). It goes to the creator 24 hours after the post goes live, or back to the founder by [these rules](/docs#changes-and-refunds).`,
      'The creator pays no fees and gets the whole price. The founder pays 10% on top, taken only when the money is released. Network costs on Base are paid by EarnKit.',
      'Payments on a blockchain cannot be reversed by EarnKit outside the escrow rules. Check your wallet address before you save it.',
      "Creators post by hand, from their own account, with X's Paid partnership label turned on, and follow X's rules and the law where they live, including any rules on paid posts and taxes. A booking a creator accepts is a promise to post by its due date.",
      'What a founder asks a creator to post must be honest and legal. No scams, no misleading claims, nothing X does not allow. X does not allow paid partnerships for crypto products in the EU, the UK or Australia.',
      "If a post doesn't match the booking, the founder can flag it until it is paid out. EarnKit reviews every flag within 2 days and either releases or refunds.",
    ],
  },
  {
    title: 'Calls booked before',
    p: [
      "EarnKit doesn't offer paid calls any more. A call that is already booked keeps [its rules](/docs#calls), which are part of these terms: when the money moves, how to pick, move or call off a time, and what happens when someone doesn't show up.",
      "EarnKit does not host or record calls. What someone tells you on a call is their own view, not EarnKit's. The booking link you get is for booking your call. Please don't pass it on.",
    ],
  },
  {
    title: 'Fair use',
    p: [
      "Don't use EarnKit to spam, to mislead people, to buy likes, reposts or follows, or to get around these terms. We can remove anyone who does. An intro that is already paid keeps its refund, and money already in escrow still follows the escrow rules.",
    ],
  },
  {
    title: 'No guarantees',
    p: [
      'What people tell us about themselves is their own word. View and engagement numbers come from public posts on X. None of it is a promise of results. EarnKit is provided as is, and to the extent the law allows, EarnKit is not liable for indirect losses or for what the people on it do.',
    ],
  },
  { title: 'Questions', p: [`${ASK_US}. If these terms change, this page changes and the date above moves.`] },
];

export const PRIVACY: Section[] = [
  {
    title: 'What we keep for an intro',
    p: [
      "What you tell us: who you'd love to meet, which one you are, what you build, what you need, your website and your email address. If you continue with X, also your name, X handle and photo from there. If not, the name you type.",
      "What you make, in one line: our server reads your website once you've confirmed your email, and an AI drafts that line. Only you see the draft, and nobody else reads the line until you confirm it, or type your own.",
      "Your company's logo: our server opens your website when you add or change it, and keeps a copy of its icon, if it finds one.",
      "The last version we looked at of your name, photo, X handle, website, which one you are and what you build. If we ask someone whether they'd like to meet you, that version is what they see.",
      "Your intros: who was asked, what they answered, the size of their team, when they're choosing if we asked that, the booking link a founder adds, and when each step happened. If the founder says you two didn't meet, also what you tell us about that. The founder may learn from our decision what you said.",
      'If you never type the code we email you, and you came without an X account, your form is deleted after about a day.',
    ],
  },
  {
    title: 'Who sees it, and when',
    p: [
      'We look at what people tell us to decide who to introduce, with the help of an AI. The company that runs it is named below.',
      "The person we ask sees the founder's name, photo, website, company logo and X handle, which one they are and what they build.",
      "Before paying, the founder sees only what the other person does and the size of their team, and, if they told us they need what the founder builds, that and when they're choosing. Name, photo, website, company logo and X handle show after the payment, and stop showing when the money goes back.",
      'The introduction is one email to both, so each then has the other\'s email address. Before that, neither of you sees it.',
      "If you say no or don't answer, we don't tell the founder who you are.",
      "\"Show me on EarnKit\" is off until you turn it on, and we have a look before anyone is shown. After that, anyone can see your name, photo, which one you are, your company's website and its logo on our home page. What you need, build or look for is never shown there. You can turn it off any time in [Your intros](/intros).",
      "We don't sell your data.",
    ],
  },
  {
    title: 'Companies that help us',
    p: [
      'Stripe takes the payment for an intro. You type your card on their page, and we never see the number. We send them your email address, the price and a code for the intro, and nothing about the person you will meet. They tell us whether it was paid, and give us a code for the card that lets us recognise an earlier refund. We keep that with the payment.',
      "Anthropic runs the AI we use. It gets what your website says, to draft the line about what you make. It also gets your answers and that line, to suggest who could be introduced to whom, without your name, email address, X handle or website address. We decide who is asked, not the AI.",
      'Resend sends our emails about intros and bookings. They get your address and what the email says.',
      'X signs you in, if you choose that. Railway runs our website and its database.',
    ],
  },
  {
    title: 'Emails, and how to stop them',
    p: [
      'We write to you about your intros: the code to confirm your address, someone who would like to meet you, the introduction itself, a question or a reminder about it, whether you two met, and your money.',
      "Every email about intros that goes to you alone has a \"Stop these emails\" link, and there is a switch in [Your intros](/intros). After that we won't introduce you to anyone. If you've paid us, we still write about your money.",
      "We keep a scrambled form of your address, so we remember that you stopped our emails, how many codes we sent you, and which refunds you had. It only tells us whether an address somebody types is yours. We keep it when the rest is deleted, so we don't write to you again by mistake.",
      'Emails about a booked post or call have their own link at the bottom to turn them off, and you can do it on your page too.',
    ],
  },
  {
    title: 'What we read from X',
    p: [
      'When you sign in with X, your public profile: name, handle, photo, bio and follower count. If you sell posts, also the public numbers on your recent posts, such as views, likes and reposts. When you deliver a post, we read the post you link.',
      'We never post for you, never follow, like or repost for you, and never read your DMs.',
    ],
  },
  {
    title: 'If you book or sell posts',
    p: [
      'We keep your X profile and post numbers, your prices, the booking, its brief and the wallet address you give for payouts. If you add an email, we keep that too.',
      "Your page shows your name, handle, photo, bio, prices and typical reach once you go live. What a founder writes to you is seen only by you two, and by EarnKit when we look into a problem.",
      "Payments for posts go through an audited escrow contract on Base. They are public, so anyone can see a booking's transactions on Basescan.",
    ],
  },
  {
    title: 'If you booked or took a call before',
    p: [
      "We keep what was needed for it: what the founder wrote, the times you two entered, and anything either of you told us about how it went. If you took calls, also your topics, your price and your booking link, which only a founder who paid you could see. If you searched for people to talk to, we keep the words you typed, and your email if you left it.",
      'EarnKit does not host or record calls.',
    ],
  },
  {
    title: 'In your browser',
    p: [
      'Signing in, opening a link from our emails, sending the form and typing the code each put a cookie in your browser, so we know it is you. Answers you have not sent yet stay in your browser. If an assistant gave you a link with your answers filled in, they are in its address, so we get them when you open it.',
      "We use no ad trackers and no third-party analytics. We count visits ourselves: the page, the site you came from, the kind of browser, and a code made from your IP address that changes every day. The IP address itself isn't kept with it. That count is on another site we run.",
    ],
  },
  {
    title: 'Deleting your data',
    p: [
      `${ASK_US} and we will delete your account and data. Tell us the email address you used, so we can find it.`,
      'Stripe keeps its own record of a payment, and we may have to keep ours for as long as the law asks. Records of finished payments for posts stay on Base, which no one can delete.',
    ],
  },
];
