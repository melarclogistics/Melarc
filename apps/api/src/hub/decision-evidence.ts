/**
 * **What a decision rested on, kept as it stood at the decision** (contract 5.209.0; migration `0266`, the independent review of PR #158, finding 6). The database's guard writes it at the approval of a repricing
 * (`order_terms_change.decision_evidence`) and of a payer correction (`payer_correction.decision_evidence`), from what it found under the locks: the recipient's agreement that stood for the amount the approval gave
 * them (a call's, or the record an officer made) and the Vendor's consent, each only where that payer's own share rose. It is **staff only** (the routes that carry it are the staff's), never worked out again from today's
 * facts, never written by a writer, and never invented for a decision made before the migration: those carry none, and a payer that needed nothing is a null member of one that does.
 */

/** How an officer received the recipient's agreement, as it was. */
export type EvidenceChannel = 'PHONE_CALL' | 'WHATSAPP';

export interface EvidenceMoney {
  readonly amount_minor: number;
  readonly currency: 'GHS';
}

/** The recipient's agreement the approval rested on. */
export interface RecipientAgreementEvidence {
  /** `CALL`: the agreement a call of the delivery carried; `RECORDED`: the record an authorised officer made for exactly this change or correction. */
  readonly source: 'CALL' | 'RECORDED';
  readonly agreed_by: 'RECIPIENT';
  /** The recipient's own share the agreement was to, in actual amounts. */
  readonly amount_due: EvidenceMoney;
  /** The day a repricing's agreement was to (a repricing only). */
  readonly service_date?: string;
  /** How the officer received it (a record only; a call has none). */
  readonly channel?: EvidenceChannel;
  /** The staff member who made the call, or recorded the agreement; null where it is not known (never invented). */
  readonly recorded_by: string | null;
  readonly recorded_by_name: string | null;
  readonly recorded_at: string | null;
}

/** The Vendor's consent the approval rested on, as it was named at the decision. */
export interface VendorConsentEvidence {
  readonly channel: 'PORTAL' | 'PHONE' | 'WHATSAPP' | 'SMS';
  readonly given_by: string;
  /** The officer who recorded it: the one who decided. */
  readonly recorded_by: string | null;
  readonly recorded_by_name: string | null;
  readonly recorded_at: string | null;
}

export interface DecisionEvidence {
  readonly recipient_agreement: RecipientAgreementEvidence | null;
  readonly vendor_consent: VendorConsentEvidence | null;
}

const jsonOf = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value);

const instantOf = (value: unknown): string | null => {
  if (typeof value !== 'string' && !(value instanceof Date)) return null;
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
};

const textOf = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' ? value : null;

/**
 * The evidence of a decided row as the contract says it, from the column; `null` where the row carries none (a decision before the migration, a rejection, a route that keeps the price). The names are the ones the
 * names function of the record gave (a staff member the function does not name is told by the identifier alone).
 */
export function decisionEvidenceOf(
  stored: unknown,
  names: ReadonlyMap<string, string>,
): DecisionEvidence | null {
  if (stored === null || stored === undefined) return null;
  const given = jsonOf(stored);
  if (typeof given !== 'object' || given === null) return null;
  const record = given as { recipient_agreement?: unknown; vendor_consent?: unknown };
  const nameOf = (id: string | null): string | null =>
    id === null ? null : (names.get(id) ?? null);

  let recipient: RecipientAgreementEvidence | null = null;
  const agreed = record.recipient_agreement;
  if (typeof agreed === 'object' && agreed !== null) {
    const a = agreed as Record<string, unknown>;
    const by = textOf(a.recorded_by);
    const source = a.source === 'CALL' ? 'CALL' : 'RECORDED';
    const channel = a.channel;
    const day = textOf(a.day);
    recipient = {
      source,
      agreed_by: 'RECIPIENT',
      amount_due: { amount_minor: Number(a.amount_minor), currency: 'GHS' },
      ...(day === null ? {} : { service_date: day }),
      ...(channel === 'PHONE_CALL' || channel === 'WHATSAPP' ? { channel } : {}),
      recorded_by: by,
      recorded_by_name: nameOf(by),
      recorded_at: instantOf(a.recorded_at),
    };
  }

  let vendor: VendorConsentEvidence | null = null;
  const consent = record.vendor_consent;
  if (typeof consent === 'object' && consent !== null) {
    const c = consent as Record<string, unknown>;
    const by = textOf(c.recorded_by);
    const channel = c.channel;
    const givenBy = textOf(c.given_by);
    // The guard holds both to the decision (`change_consent_blocker`): a stored value that is neither is no consent and is never made one.
    if (
      givenBy !== null &&
      (channel === 'PORTAL' || channel === 'PHONE' || channel === 'WHATSAPP' || channel === 'SMS')
    ) {
      vendor = {
        channel,
        given_by: givenBy,
        recorded_by: by,
        recorded_by_name: nameOf(by),
        recorded_at: instantOf(c.recorded_at),
      };
    }
  }
  return { recipient_agreement: recipient, vendor_consent: vendor };
}
