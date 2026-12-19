import type { ReactNode } from 'react';

import { DescriptionList } from '../../../../components/ui/description-list/DescriptionList';
import { Link } from '../../../../components/ui/link/Link';
import type { LocationChangeView } from '../../../../platform/dispatch/location-shape';
import { LOCATION_WORDS } from '../../../../platform/problem/location-copy';
import { Section } from '../confirmation/Section';
import {
  agreementItems,
  askedItems,
  decisionItems,
  placeItems,
  standingOf,
  titleOf,
} from './location-presentation';
import './location-change.css';

/**
 * One request to change an order's place, as a panel (SLICE-002, E5, R7): **what became of it** at the head, **the place in force beside the place asked for**, who asked and who recorded it, what the call
 * agreed (or that none was recorded), and what was decided, by whom and why. It is lists of facts and no table, so that nothing scrolls sideways on a narrow screen. It decides nothing and draws no assessment: the
 * read carries none. The acts, where there are any, are the page's and arrive as `acts`.
 */
export function LocationRequestSection({
  request,
  waiting,
  acts,
  callPath,
}: {
  readonly request: LocationChangeView;
  /** The newest request that waits: the one the acts of the page apply to. */
  readonly waiting: boolean;
  readonly acts?: ReactNode;
  /** The parcel's call page, where the rider's own call is seen: given only to a session that may open it, so that no link leads anyone to a refusal. */
  readonly callPath?: string;
}) {
  const decided = decisionItems(request);
  return (
    <Section title={titleOf(request, waiting)}>
      <div className="location-request">
        <p className="location-request__standing">{standingOf(request)}</p>
        <div className="location-places">
          <DescriptionList
            heading={LOCATION_WORDS.places.original}
            headingLevel={3}
            items={placeItems(request.original)}
          />
          <DescriptionList
            heading={LOCATION_WORDS.places.requested}
            headingLevel={3}
            items={placeItems(request.requested)}
          />
        </div>
        <DescriptionList items={askedItems(request)} />
        {request.agreement === null ? (
          <p className="location-note">{LOCATION_WORDS.agreement.none}</p>
        ) : (
          <DescriptionList
            heading={LOCATION_WORDS.agreement.heading}
            headingLevel={3}
            items={[
              ...agreementItems(request.agreement),
              // The call that applied the place confirms this change only: the rider's own call on the day of delivery is a separate requirement that this page does not read (B10-07). It is never told as done.
              ...(request.agreement.applied
                ? [
                    {
                      label: LOCATION_WORDS.agreement.riderCall.label,
                      value: (
                        <>
                          {LOCATION_WORDS.agreement.riderCall.text}
                          {callPath === undefined ? null : (
                            <>
                              {' '}
                              <Link to={callPath}>{LOCATION_WORDS.agreement.riderCall.link}</Link>
                            </>
                          )}
                        </>
                      ),
                    },
                  ]
                : []),
            ]}
          />
        )}
        {decided.length === 0 ? null : <DescriptionList items={decided} />}
        {acts}
      </div>
    </Section>
  );
}
