import { fake } from '../../../../lib/intros/fake-stripe';
import { payPage } from '../../actions';
import { testOn } from '../../on';

export const dynamic = 'force-dynamic';

/** In the place of Stripe's page. */
export default async function PayPage({ params }: { params: Promise<{ id: string }> }) {
  if (!testOn()) return null;
  const { id } = await params;
  const page = fake.state.pages.get(id);
  if (!page || page.status !== 'open') return <><h1>This payment page is closed</h1><p>Go back and press the button again.</p></>;
  return (
    <>
      <h1>One meeting, ${(page.amount ?? 0) / 100}</h1>
      <p>This stands in for Stripe. No card, no money.</p>
      <form action={payPage}>
        <input type="hidden" name="id" value={id} />
        <button className="tbtn dark" name="do" value="pay">Pay</button>
        <button className="tbtn" name="do" value="cancel">Cancel</button>
      </form>
    </>
  );
}
