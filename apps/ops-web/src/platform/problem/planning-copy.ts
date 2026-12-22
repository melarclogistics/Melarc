import type { CopyRule } from './problem-copy';

/**
 * The words of the planning screens (SLICE-002, E3: the ready pool, the run builder and the day's runs), keyed by operation, context and code like the rest of the table and proposed for the Product
 * Owner to review with the composed screens. A refusal that declares a `details.rule` is worded by it, and a rule with no words falls back to the operation's own. No wording names a role, a key, a
 * number of a recipient, an invented capacity or a delivery time: Melarc offers no preferred or strict delivery window.
 */
const OTHER_HUB = 'This hub is not one your account works in.';

export const PLANNING_COPY: readonly CopyRule[] = [
  // The pool.
  { operation: 'listReadyPool', text: 'The ready pool could not be loaded.' },
  {
    operation: 'listReadyPool',
    code: 'VALIDATION_FAILED',
    text: 'That day, zone or place was not accepted. Choose a whole day and one of the zones listed.',
  },
  { operation: 'listReadyPool', code: 'HUB_SCOPE_VIOLATION', text: OTHER_HUB },
  {
    operation: 'lookupRecords',
    context: 'pool-search',
    text: 'The search could not be finished. The pool below is as it was read.',
  },
  {
    operation: 'lookupRecords',
    context: 'pool-search',
    code: 'VALIDATION_FAILED',
    text: 'Type at least two characters, and at most 64, to search.',
  },
  {
    operation: 'listHeldParcels',
    context: 'pool',
    text: 'The held parcels could not be loaded. Open the held parcels to see them.',
  },

  // The runs of the day.
  { operation: 'listDeliveryRuns', text: 'The delivery runs could not be loaded.' },
  {
    operation: 'listDeliveryRuns',
    code: 'VALIDATION_FAILED',
    text: 'That filter was not accepted. Choose a state, a whole day and one of the choices listed.',
  },
  {
    operation: 'listDeliveryRuns',
    context: 'cursor',
    code: 'VALIDATION_FAILED',
    text: 'That page of the runs could not be opened: its place in the list was not accepted. Go back to the first page to start again.',
  },
  {
    operation: 'listDeliveryRuns',
    context: 'strip',
    text: 'The runs already made for this day could not be loaded, so they are not listed here.',
  },

  // Saving a draft run.
  {
    operation: 'createDeliveryRun',
    text: 'The run could not be saved. Nothing was reserved: your choice is kept, so try again.',
  },
  {
    operation: 'createDeliveryRun',
    code: 'VALIDATION_FAILED',
    text: 'Some parcels were not accepted. They are marked below; the rest of your choice is kept and nothing was reserved.',
  },
  {
    operation: 'createDeliveryRun',
    code: 'ORDER_NOT_COMMERCIALLY_CLEARED',
    text: 'Some parcels are not paid for or reserved yet. They are marked below; the rest of your choice is kept and nothing was reserved.',
  },
  {
    operation: 'createDeliveryRun',
    code: 'STATE_CONFLICT',
    text: 'Some parcels were put on another run while you chose. They are marked below; the rest of your choice is kept and nothing was reserved.',
  },
  // A parcel changed after the officer chose it (Batch 12, finding F): the whole save is refused by the rule the API declares, as nothing saved, with the way forward. The parcels are marked at their places.
  {
    operation: 'createDeliveryRun',
    context: 'parcel_changed',
    code: 'STATE_CONFLICT',
    text: 'A parcel changed after you chose it, so the run was not saved. The parcels that changed are marked: look at them, then choose again.',
  },
  {
    operation: 'createDeliveryRun',
    code: 'REASON_REQUIRED',
    text: 'Say why a higher-priority parcel of a zone is left out of this run.',
  },
  {
    operation: 'createDeliveryRun',
    code: 'SERVICE_DATE_NOT_PERMITTED',
    text: 'Melarc delivers from Monday to Saturday, and not on a day that has passed. Choose another day.',
  },
  {
    operation: 'createDeliveryRun',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t build delivery runs. Ask an administrator for access.',
  },
  {
    operation: 'createDeliveryRun',
    code: 'IDEMPOTENCY_KEY_CONFLICT',
    text: 'This save was already sent with other choices. Read the day’s runs, then save again.',
  },
];
