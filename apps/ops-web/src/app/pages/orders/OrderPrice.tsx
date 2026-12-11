import { useEffect, useRef } from 'react';

import { Button } from '../../../components/ui/button/Button';
import { Checkbox } from '../../../components/ui/checkbox/Checkbox';
import { DescriptionList } from '../../../components/ui/description-list/DescriptionList';
import { formatMinor } from '../../../components/ui/money/money-value';
import { ORDERS_WORDS as WORDS } from '../../../platform/problem/orders-copy';
import { OrderReview } from './OrderReview';
import type { OrderFlow } from './use-order-flow';
import './orders-pages.css';

const P = WORDS.form.price;
const F = WORDS.form;

/**
 * The price beside the form (D-S7-2, 23 November 2026): what the server worked out for what is entered, **drawn and never calculated**, or what it is doing (waiting for the parcel to be filled in, checking, or
 * unable to price what was entered: the fields say why). When the price changed at the save, the earlier one is shown beside the new one and **the focus goes to it**, so that the officer reads it before the
 * save that says the new figure is pressed.
 */
export function OrderPrice({
  flow,
  holds,
}: {
  readonly flow: OrderFlow;
  /** The price the order being changed holds now, in pesewas, as the order says it: drawn while no new price is (the change page opens with it, and the order now is drawn beside the new price once there is one). */
  readonly holds?: number | null;
}) {
  const box = useRef<HTMLDivElement>(null);
  const { price } = flow;
  const earlier = price.kind === 'ready' ? price.earlier : undefined;
  useEffect(() => {
    // The focus moves to the new figure so that it is read, and **the page does not move with it**: a finger that is still on its way down for a second tap must find the screen where the first tap left it.
    if (earlier !== undefined) box.current?.focus({ preventScroll: true });
  }, [earlier]);
  return (
    <section className="orders-price" aria-labelledby="orders-price-title">
      <h2 id="orders-price-title" className="orders-price__title">
        {P.title}
      </h2>
      <div aria-live="polite">
        {price.kind === 'ready' ? (
          // Reachable by keyboard: where the column beside the form is taller than the screen it scrolls, and a scrolling region that nothing in it can take focus in is out of a keyboard user's reach (WCAG 2.1.1).
          <div
            ref={box}
            tabIndex={0}
            role="group"
            aria-labelledby="orders-price-title"
            className="orders-price__body"
          >
            <OrderReview terms={price.terms} earlier={price.earlier} />
          </div>
        ) : (
          <>
            {holds === undefined || holds === null ? null : (
              <DescriptionList
                items={[
                  { label: WORDS.review.beforeAmend.total, value: formatMinor(holds, 'GHS') },
                ]}
              />
            )}
            {price.kind === 'failed' ? (
              // The check itself failed, for a reason that is no field's: nothing the officer entered is lost, and a press checks again.
              <div className="orders-price__failed">
                <p className="orders-note">{P.failed}</p>
                <p className="orders-note">{P.kept}</p>
                <Button type="button" variant="secondary" onClick={flow.checkAgain}>
                  {F.acts.checkAgain}
                </Button>
              </div>
            ) : (
              <p className="orders-note">
                {price.kind === 'checking'
                  ? P.checking
                  : price.kind === 'refused'
                    ? P.refused
                    : P.waiting}
              </p>
            )}
          </>
        )}
        {price.kind === 'ready' && flow.offDay.required && flow.offDay.amount !== null ? (
          // D-CL8: the premium of a delivery outside its corridor's batch day was agreed outside the system; the officer says so for these terms, and the API refuses the save without it.
          <div className="orders-premium">
            <p className="orders-note" id="orders-premium-notice">
              {P.premium(formatMinor(flow.offDay.amount.amount_minor, 'GHS'))}
            </p>
            <Checkbox
              name="offDayPremiumConfirmed"
              size="lg"
              label={P.premiumConfirm}
              help={P.premiumConfirmHelp}
              checked={flow.offDay.confirmed}
              onChange={(event) => {
                flow.offDay.confirm(event.target.checked);
              }}
            />
          </div>
        ) : null}
      </div>
    </section>
  );
}
