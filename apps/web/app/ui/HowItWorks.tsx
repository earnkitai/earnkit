import { LockSimple } from '@phosphor-icons/react/dist/ssr';

export function HowItWorks() {
  return (
    <section className="howit" aria-labelledby="how-title">
      <h2 id="how-title" className="ext">How it works</h2>
      <div className="tiles">
        <div className="tile">
          <div className="stg stg1" aria-hidden="true">
            <div className="flt f1">
              <div className="mut" style={{ fontSize: 12 }}>Your price for a post</div>
              <div className="ext fbig">$180</div>
            </div>
          </div>
          <div className="tcopy">
            <div className="tnum">01</div>
            <h3>Set your price</h3>
            <p>You pick the number for each format. Change it any time.</p>
          </div>
        </div>
        <div className="tile">
          <div className="stg stg2" aria-hidden="true">
            <div className="flt f2">
              <div className="frow">
                <div className="flogo">D</div>
                <div className="fname">Draftbase</div>
                <span className="chipf"><LockSimple weight="fill" />Locked</span>
              </div>
              <div className="ext fmid">$540</div>
              <div className="mut" style={{ fontSize: 12, marginTop: 4 }}>Video · by Dec 29</div>
            </div>
          </div>
          <div className="tcopy">
            <div className="tnum">02</div>
            <h3>Get booked</h3>
            <p>Say yes, then the founder locks the money on Base.</p>
          </div>
        </div>
        <div className="tile">
          <div className="stg stg3" aria-hidden="true">
            <div className="flt f3">
              <div className="coin">$</div>
              <div>
                <div className="fname" style={{ fontSize: 13.5 }}>You got $540</div>
                <div className="mut" style={{ fontSize: 12, marginTop: 2 }}>USDC on Base · just now</div>
              </div>
            </div>
          </div>
          <div className="tcopy">
            <div className="tnum">03</div>
            <h3>Get paid</h3>
            <p>24 hours after it&apos;s live. No fees for creators.</p>
          </div>
        </div>
      </div>
    </section>
  );
}
