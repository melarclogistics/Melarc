import type { TimelineEntry } from '../../../../components/ui/timeline/Timeline';
import type { CommitmentView } from '../../../../platform/dispatch/commitment-shape';
import { formatInstant } from '../../../../platform/time/format-time';
import { serviceDateText } from '../../pickup/pickup-presentation';
import './commitment-pages.css';
import { ordinalText, storyOf } from './commitment-presentation';

/**
 * One promise as a step of the history (SLICE-002, E5, R8): its place in the order of promises and the day Melarc promised, who asked and why told as a pair, the day ordinary service gave, the day asked for
 * where one was, when it was recorded and, if a later promise replaced it, when. **The promise in force is the current step** (the only one, as the judge holds); the earlier ones are drawn as the read gave
 * them, never edited, and nothing here can change one. **No identifier is drawn** (an id is not a name), no window, no extension and no count of days.
 */
export function promiseEntry(promise: CommitmentView): TimelineEntry {
  const recorded = formatInstant(promise.created_at) ?? promise.created_at;
  const replaced =
    promise.superseded_at === null
      ? undefined
      : (formatInstant(promise.superseded_at) ?? promise.superseded_at);
  return {
    key: promise.id,
    title: `${ordinalText(promise.sequence)} promise: ${serviceDateText(promise.committed_date)}`,
    current: promise.superseded_at === null,
    details: (
      <ul className="commitment-lines">
        <li>{storyOf(promise)}</li>
        <li>{`Original day: ${serviceDateText(promise.default_date)}.`}</li>
        {promise.requested_date === null ? null : (
          <li>{`Asked for: ${serviceDateText(promise.requested_date)}.`}</li>
        )}
        <li>{`Recorded ${recorded}.`}</li>
        {replaced === undefined ? null : <li>{`Replaced ${replaced}.`}</li>}
      </ul>
    ),
  };
}
