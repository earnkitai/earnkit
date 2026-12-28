import { getSession } from '../../../../lib/auth/session'
import { introsOn } from '../../../../lib/intros/base'
import { logoForOwner, logoResponse } from '../../../../lib/intros/logo'

export const dynamic = 'force-dynamic'

/** Someone's company logo, for the owner alone. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await getSession()
  return logoResponse(introsOn() ? await logoForOwner({ xUserId: s?.xUserId }, Number((await params).id)) : null)
}
