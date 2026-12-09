import type { CopyRule } from './problem-copy';

/**
 * The words of blocking an ad-hoc sender and of lifting the block (SLICE-008, D-08-09; `blockAdHocSender`, `liftAdHocSenderBlock`, `listAdHocSenderBlocks`), keyed by operation, context and code like the rest of the table,
 * and **drafts for the Product Owner to approve**. Each says what happened and what the person can do, in the interface's voice: no apology, no blame, no value the person typed, nothing about a role or a key (**a refusal
 * of the reach names no role**: the screen cannot tell the tier of a session, so the person chooses the reach and is told, in words that name nobody, when the account cannot use the one chosen), and nothing that says
 * why a booking was refused: a block is read on the request, by the staff its reach reaches, and never told to the sender.
 */
const NEEDS_REASON = 'Say why. A reason is needed to block a sender.';
const REASON_REFUSED =
  'The reason was not accepted. Use one line of at most 1000 characters, with no email address or phone number in it.';

export const SENDER_BLOCK_COPY: readonly CopyRule[] = [
  // Reading the blocks.
  { operation: 'listAdHocSenderBlocks', text: 'The blocks of this sender could not be loaded.' },
  {
    operation: 'listAdHocSenderBlocks',
    code: 'NOT_FOUND',
    text: 'This sender could not be found. Read the request again.',
  },

  // Blocking.
  {
    operation: 'blockAdHocSender',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t block a sender there. Choose the other place, or ask an administrator for access.',
  },
  {
    operation: 'blockAdHocSender',
    code: 'NOT_FOUND',
    text: 'This sender could not be found. Read the request again.',
  },
  {
    operation: 'blockAdHocSender',
    code: 'STATE_CONFLICT',
    text: 'This sender is already blocked there. Read the blocks again.',
  },
  {
    operation: 'blockAdHocSender',
    code: 'IDEMPOTENCY_KEY_CONFLICT',
    text: 'This form changed after it was sent. Read the blocks, then start again if the block is not there.',
  },
  { operation: 'blockAdHocSender', code: 'REASON_REQUIRED', text: NEEDS_REASON },
  {
    operation: 'blockAdHocSender',
    code: 'VALIDATION_FAILED',
    context: 'reason',
    text: REASON_REFUSED,
  },
  {
    operation: 'blockAdHocSender',
    code: 'VALIDATION_FAILED',
    context: 'scope',
    text: 'Choose where the block applies.',
  },
  {
    operation: 'blockAdHocSender',
    code: 'VALIDATION_FAILED',
    context: 'grounds',
    text: 'Choose one of the four grounds.',
  },
  {
    operation: 'blockAdHocSender',
    code: 'VALIDATION_FAILED',
    text: 'The block was not accepted. Choose where it applies and the grounds, give a reason and try again.',
  },

  // Lifting.
  {
    operation: 'liftAdHocSenderBlock',
    code: 'PERMISSION_DENIED',
    text: 'Your account can’t lift a block. Ask an administrator for access.',
  },
  {
    operation: 'liftAdHocSenderBlock',
    code: 'INSUFFICIENT_AUTHORITY',
    text: 'This block was made by a higher authority, so only that authority can lift it.',
  },
  {
    operation: 'liftAdHocSenderBlock',
    code: 'NOT_FOUND',
    text: 'This block could not be found. Read the blocks again.',
  },
  {
    operation: 'liftAdHocSenderBlock',
    code: 'STATE_CONFLICT',
    text: 'Nothing was changed: this block is already lifted. Read the blocks again.',
  },
  {
    operation: 'liftAdHocSenderBlock',
    code: 'IDEMPOTENCY_KEY_CONFLICT',
    text: 'This form changed after it was sent. Read the blocks, then start again.',
  },
  {
    operation: 'liftAdHocSenderBlock',
    code: 'REASON_REQUIRED',
    text: 'Say why. A reason is needed to lift a block.',
  },
  {
    operation: 'liftAdHocSenderBlock',
    code: 'VALIDATION_FAILED',
    context: 'reason',
    text: REASON_REFUSED,
  },
];
