import { fakeMailOn } from '../../lib/intros/fake-mail';
import { fakeStripeOn } from '../../lib/intros/fake-stripe';
import { stripeKey } from '../../lib/intros/stripe';
import { introsOn } from '../../lib/intros/base';

/** The test pages: only with fake emails, and a fake Stripe or its test key. None of them works in production. */
export const testOn = () => process.env.NODE_ENV !== 'production' && introsOn() && (fakeStripeOn() || !!stripeKey()) && fakeMailOn();
