import { ArrowBendUpLeft, ChatCenteredText, Microphone, Phone, Quotes, VideoCamera } from '@phosphor-icons/react/dist/ssr';

export const FORMAT = {
  post: { label: 'Post', Icon: ChatCenteredText },
  video: { label: 'Video', Icon: VideoCamera },
  podcast: { label: 'Podcast', Icon: Microphone },
  quote: { label: 'Quote post', Icon: Quotes },
  reply: { label: 'Reply', Icon: ArrowBendUpLeft },
  call: { label: 'Call', Icon: Phone },
} as const;

export { money } from '../../../lib/money';
/** "Dec 29", in UTC like every booking clock. */
export const day = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
/** YYYY-MM-DD in UTC, for date inputs. */
export const isoDay = (d: Date) => d.toISOString().slice(0, 10);
export const firstName = (name: string, fallback: string) => name.trim().split(/\s+/)[0] || fallback;
/** "Mar 3" from YYYY-MM-DD, in UTC like the booking clocks. */
export const short = (iso: string) => {
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
};
