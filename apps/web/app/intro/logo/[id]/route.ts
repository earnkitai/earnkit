import { introsOn } from '../../../../lib/intros/base'
import { logoResponse } from '../../../../lib/intros/logo'
import { shownLogo } from '../../../../lib/intros/shown'

export const dynamic = 'force-dynamic'

/** The company logo of someone on the home page. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const logo = introsOn() && /^[1-9]\d{0,14}$/.test(id) ? await shownLogo(Number(id)) : null
  // Kept nowhere, so that it is gone when they are.
  return logoResponse(logo)
}
