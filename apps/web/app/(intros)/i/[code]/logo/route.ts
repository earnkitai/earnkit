import { introsOn } from '../../../../../lib/intros/base';
import { logoResponse } from '../../../../../lib/intros/logo';
import { logoOfOther } from '../../../../../lib/intros/view';
import { asker } from '../../../../../lib/intros/who';

export const dynamic = 'force-dynamic';

/** The logo of the other side's company, for whoever sees their name now. */
export async function GET(_: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return logoResponse(introsOn() ? await logoOfOther(code, await asker(code)) : null);
}
