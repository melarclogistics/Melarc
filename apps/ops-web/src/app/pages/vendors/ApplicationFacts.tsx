import { DescriptionList } from '../../../components/ui/description-list/DescriptionList';
import { StatusBadge } from '../../../components/ui/status-badge/StatusBadge';
import { formatInstant } from '../../../platform/time/format-time';
import type { VendorOrganizationView } from '../../../platform/vendor/vendor-organization-shape';
import {
  channelSentence,
  registeredKindsSentence,
  VENDOR_APPLICATION_MAP,
} from './vendor-presentation';

/** A person and the moment, in one line: who made or decided the application, by name (an officer whose name cannot be read is "An officer", and never an identifier). */
function actedBy(name: string | null, at: string | null): string {
  const when = at === null ? undefined : formatInstant(at);
  const who = name ?? 'An officer';
  return when === undefined ? who : `${who} · ${when}`;
}

/**
 * What the server states of a vendor's application, as the record shows it and as the account's page shows it (SLICE-008): where it stands, who made it and when, who decided it and when,
 * for a rejection why, which kinds of setup channel the vendor registered and, once approved, which kind the approver chose. **It has no address, no number, no secret and no link to
 * draw**: the read says whether a phone and an email were registered and which kind was chosen, and the guard that judged the answer reads no other field.
 */
export function ApplicationFacts({
  organization,
}: {
  readonly organization: VendorOrganizationView;
}) {
  const decided = organization.decided_at !== null;
  return (
    <DescriptionList
      items={[
        {
          label: 'Standing',
          value: (
            <StatusBadge status={organization.operational_status} map={VENDOR_APPLICATION_MAP} />
          ),
        },
        {
          label: 'Made by',
          value: actedBy(organization.created_by_name, organization.created_at),
        },
        ...(decided
          ? [
              {
                label:
                  organization.operational_status === 'REJECTED' ? 'Rejected by' : 'Decided by',
                value: actedBy(organization.decided_by_name, organization.decided_at),
              },
            ]
          : []),
        ...(organization.decision_reason === null
          ? []
          : [{ label: 'Reason', value: organization.decision_reason }]),
        { label: 'Setup channels', value: registeredKindsSentence(organization) },
        ...(organization.delivery_channel === null
          ? []
          : [{ label: 'Setup link', value: channelSentence(organization) }]),
      ]}
    />
  );
}
