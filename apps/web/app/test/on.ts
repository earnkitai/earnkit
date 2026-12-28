import { fakeMailOn } from '../../lib/intros/fake-mail';
import { fakeStripeOn } from '../../lib/intros/fake-stripe';
import { introsOn } from '../../lib/intros/base';

/** The test pages: only with both fakes, which refuse to be on in production. */
export const testOn = () => process.env.NODE_ENV !== 'production' && introsOn() && fakeStripeOn() && fakeMailOn();
