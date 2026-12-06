/**
 * The free text an officer writes on a rider (SLICE-009): the note of a decision and of an availability, and the reason of a suspension, a reactivation and an offboarding. The contract takes it as
 * **one line of at most 1000 characters** (`RiderIdentityApproval.note`, `RiderAvailabilityChange.note`, `RiderSuspension.reason`), counted in UTF-16 code units as the audit counts them, with no
 * control character; its other screening (no email address, no international number) is the server's, told at the field it names.
 */
export const NOTE_LIMIT = 1000;

function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit < 0x20 || unit === 0x7f) return true;
  }
  return false;
}

/** A text the server would refuse for certain: more than one line, or longer than it keeps. Its other screening is the server's, and its refusal is told at the text. */
export const noteRefused = (text: string): boolean =>
  hasControlCharacter(text) || text.length > NOTE_LIMIT;
