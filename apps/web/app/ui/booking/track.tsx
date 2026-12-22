import { Coins, HandTap, LockSimple, PaperPlaneTilt } from '@phosphor-icons/react/dist/ssr';
import type { BookingState } from '../../../lib/booking/machine';
import { Track } from './Steps';
import { FORMAT, day } from './format';
import type { Booking } from '../../../lib/booking/machine';

/** The track for one booking, with the dates each step has (or is due). */
export function BookingTrack({ state, b }: { state: BookingState; b: Booking }) {
  const f = FORMAT[b.format];
  const dates: Partial<Record<number, string>> = {
    0: day(b.createdAt),
    ...(b.acceptedAt ? { 1: day(b.acceptedAt) } : {}),
    ...(b.fundedAt ? { 2: day(b.fundedAt) } : {}),
    3: b.liveAt ? day(b.liveAt) : b.dueAt ? `by ${day(b.dueAt)}` : '',
    ...(b.releasedAt ? { 4: day(b.releasedAt) } : {}),
  };
  if (!dates[3]) delete dates[3];
  return (
    <Track
      state={state}
      icons={[<PaperPlaneTilt key="r" size={19} />, <HandTap key="a" size={19} />, <LockSimple key="l" size={19} />, <f.Icon key="v" size={19} />, <Coins key="p" size={19} />]}
      dates={dates}
    />
  );
}
