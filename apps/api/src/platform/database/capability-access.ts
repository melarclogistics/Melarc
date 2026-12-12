import type { TaskCapability } from './task-capabilities.js';
import {
  API_RUNTIME_ROLE,
  MIGRATION_ROLE,
  PROVISIONING_ROLE,
  WORKER_RUNTIME_ROLE,
} from './technical-roles.js';

/**
 * The access matrix per capability (data-scope-registry.md §5.2; SECURITY_DESIGN.md §14.1 and §14.17): for each task
 * capability, the technical identity that holds its grants, where a context under it is opened, the tables it may touch
 * with the statements it may run on each, how it looks rows up and what it returns.
 *
 * The registry owns the rules and this is their machine-readable form. A test reads the registry and fails when the
 * capabilities, their identities or their tables disagree, so a change is made in both in one change. The statements
 * and restrictions are kept as the registry words them: they say what the grants of the table's own migration must
 * be, and the grants of the tables that exist are checked against them and the registry by `src/test-support/registry-grants.ts` (S0.8 onward).
 *
 * A capability is a label and not an identity. What stops code that already runs as the API from asserting one is the
 * grant set: the label is usable only against the tables listed here and only with the DML granted to the identity
 * that legitimately needs it. `capabilityPermittedFor` refuses a context whose capability is not its connection's.
 */

/**
 * The technical identities that hold the grants of a capability (registry §5, `api`, `worker`, `provisioning` and `migration`).
 * `migration` holds exactly one, `policy_change`, and no application process connects as it: the capability is asserted by the
 * two database functions of migration 0017 for their own statements, and only this identity may execute them.
 */
export const IDENTITY_ROLES = {
  api: API_RUNTIME_ROLE,
  worker: WORKER_RUNTIME_ROLE,
  provisioning: PROVISIONING_ROLE,
  migration: MIGRATION_ROLE,
} as const;

export type TechnicalIdentity = keyof typeof IDENTITY_ROLES;

export type Statement = 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE';

export interface TableAccess {
  /** The table by the registry's name. */
  readonly table: string;
  readonly statements: readonly Statement[];
  /** What the registry limits the statements to, in its words. */
  readonly restriction?: string;
}

export interface CapabilityAccess {
  readonly identity: TechnicalIdentity;
  /** The registry's "opened only by". */
  readonly opener: string;
  /**
   * The directories under `src/` that may open a context under the capability, as a check of source text can see it. A
   * task that opens one elsewhere changes this line, and a review sees it.
   */
  readonly openedUnder: readonly string[];
  readonly tables: readonly TableAccess[];
  readonly lookups: string;
  readonly returns: string;
}

const on = (
  tables: readonly string[],
  statements: readonly Statement[],
  restriction?: string,
): TableAccess[] =>
  tables.map((table) => ({
    table,
    statements,
    ...(restriction === undefined ? {} : { restriction }),
  }));

export const CAPABILITY_ACCESS: Readonly<Record<TaskCapability, CapabilityAccess>> = {
  authentication: {
    identity: 'api',
    opener:
      'The credential services of platform/auth: sign-in, challenge, setup, enrolment, recovery and session lookup',
    openedUnder: ['platform/auth/'],
    tables: [
      ...on(
        ['StaffIdentity', 'RiderIdentity', 'VendorAccount', 'VendorCredential'],
        ['SELECT', 'UPDATE'],
        'UPDATE of the credential record only (hash, failed-attempt count, lock time, establishment)',
      ),
      ...on(
        ['Session', 'MfaChallenge', 'RiderSignInChallenge', 'SetupGrant', 'RecoveryRequest'],
        ['SELECT', 'INSERT', 'UPDATE'],
        'UPDATE of state and counters',
      ),
      ...on(
        ['MfaFactor', 'RegisteredDevice'],
        ['SELECT', 'INSERT', 'UPDATE'],
        'UPDATE of status and replay counter',
      ),
      ...on(
        [
          'Permission',
          'RoleBundle',
          'RoleBundleGrant',
          'FixedPermissionPolicy',
          'Hub',
          'Setting',
          'ReasonCode',
          // The status of a vendor account's organisation, which a vendor's recovery is judged on (S0.50, credential-recovery.md 5.7).
          'VendorOrganization',
        ],
        ['SELECT'],
      ),
      ...on(
        ['CredentialDeliveryJob'],
        ['INSERT', 'UPDATE'],
        'UPDATE of state and the payload column only, to cancel and erase when the redemption record is consumed, superseded or invalidated',
      ),
      ...on(
        ['IdempotencyRecord'],
        ['SELECT', 'INSERT', 'UPDATE'],
        'UPDATE that erases the sealed columns only, for the grant just consumed, superseded or invalidated; and a vendor’s own unsealed record of requestAdditionalDeviceGrant, kept on its behalf (migration 0036, S0.49)',
      ),
      ...on(['AuditEvent'], ['INSERT']),
    ],
    lookups:
      'By the key the request presents; the credential repository port exposes by-key lookups and no list or scan method',
    returns:
      'What the decision needs (status, credential record, factor state, the bundle to snapshot) and never a credential value to a caller; no business table and no DELETE',
  },
  rate_limit: {
    identity: 'api',
    opener: 'The limiter adapter',
    openedUnder: ['platform/limiter/'],
    tables: [
      ...on(['RateLimitAdmission'], ['SELECT', 'INSERT', 'DELETE'], 'DELETE of expired rows'),
      ...on(
        ['Setting'],
        ['SELECT'],
        'the six rate_limit_* rows (the buckets names, settings.md section 7.7) and the sub-ceiling that is counted beside them (provider_initiating_operation_ceiling_per_minute, migration 0073), and no other row; no write (migration 0012, the Gate 2 correction, OB-102)',
      ),
    ],
    lookups: 'A bucket and a key digest',
    returns:
      'The admitted timestamps in the window and nothing else; reads the bucket limit in its own transaction',
  },
  configuration: {
    identity: 'api',
    opener:
      'The configuration reader of platform/settings, for a server-side rule evaluated on behalf of any principal',
    openedUnder: ['platform/settings/'],
    tables: [
      ...on(['HubSetting', 'ServiceZone', 'ServiceZoneAlias'], ['SELECT']),
      ...on(
        ['Hub'],
        ['SELECT'],
        'the hub the rule is evaluated for, for its name (the hub code of an operational code, MSC-DEC-202); no write (migration 0045)',
      ),
      ...on(
        ['Setting'],
        ['SELECT'],
        'the COMPANY-scope rows (the company-wide business rules, settings.md section 7.1) and no PLATFORM row; no write (migration 0042)',
      ),
    ],
    lookups: 'A hub and an instant; the company rules by key',
    returns:
      'The values in force at that instant with their hub, key, scope, version and value, and never a row of another hub or a PLATFORM setting',
  },
  seed: {
    identity: 'provisioning',
    opener: 'The seed command',
    openedUnder: ['platform/database/seed/', 'tools/seed/', 'tools/fixtures/'],
    tables: [
      ...on(
        ['ServiceZone', 'ServiceZoneAlias', 'HubSetting'],
        ['INSERT'],
        'additive and idempotent, and only inside melarc.seed_hub_configuration (migration 0042): the identity holds no privilege on these tables',
      ),
      ...on(
        [
          'Hub',
          'Setting',
          'ReasonCode',
          'Permission',
          'RoleBundle',
          'RoleBundleGrant',
          'FixedPermissionPolicy',
        ],
        ['INSERT'],
        'INSERT into an empty set, once, and only inside melarc.initialize_reference_data (migration 0005): the identity holds no privilege on these tables, and the function refuses unless all seven are empty',
      ),
      ...on(
        ['RiderIdentity'],
        ['INSERT'],
        'the non-production demonstration fixture of MIGRATION_AND_SEEDING.md §4a: Local and Staging only',
      ),
    ],
    lookups:
      'No lookup: the identity holds no privilege on the tables it seeds. The emptiness check is a count inside the initialization function, which returns the number of rows it inserted and nothing read',
    returns: 'Refuses when its target is not empty; production refuses the fixtures',
  },
  credential_delivery: {
    identity: 'worker',
    opener: 'The credential-delivery worker process',
    openedUnder: ['platform/delivery/worker/', 'platform/delivery/retention/'],
    tables: [
      ...on(
        ['CredentialDeliveryJob'],
        ['SELECT', 'UPDATE'],
        'UPDATE of lease, attempt, outcome and the payload column (to erase it)',
      ),
      ...on(['SetupGrant', 'RecoveryRequest'], ['SELECT'], 'SELECT of state and expiry only'),
      ...on(['IdempotencyRecord'], ['UPDATE'], 'UPDATE that erases the sealed columns only'),
    ],
    lookups:
      'Claims jobs from its own table by state, due time and lease, never by scanning another table',
    returns:
      'Decrypts a payload in memory for the one send and never writes the decrypted value anywhere',
  },
  notification: {
    identity: 'worker',
    opener: 'The notification lane of the delivery worker process',
    openedUnder: ['platform/notifications/'],
    tables: [
      ...on(
        ['Outbox'],
        ['SELECT', 'UPDATE'],
        'UPDATE of the relay bookkeeping only (state, schedule, lease, outcome); the envelope never changes',
      ),
      ...on(
        ['Notification'],
        ['SELECT', 'INSERT', 'UPDATE'],
        'INSERT queued, held-back or feed rows only, under the leased envelope; UPDATE of state, schedule, lease, outcome, provider reference and receipt bookkeeping',
      ),
      ...on(
        ['PickupRequest'],
        ['SELECT'],
        'the one request the envelope names, and the columns a message is made from',
      ),
      ...on(['AdHocSender'], ['SELECT'], 'the one sender of that request: name and number'),
      ...on(
        ['PickupManifest'],
        ['SELECT'],
        'the one manifest the envelope names (S1.21, migration 0062): its code, state, day, hub and rider, the columns the rider’s text is made from',
      ),
      ...on(
        ['RiderIdentity'],
        ['SELECT'],
        'the one rider that manifest is given to: id and number, the number read for one send and held in memory only (migration 0062)',
      ),
      ...on(
        ['CollectionHandshake'],
        ['SELECT'],
        'the one handshake of the request the envelope names (S1.27, migrations 0070 and 0073): its stop, direction, state, generation, key version, code length and end, the columns a code is made from, the length being the one the code was made with; never the digest, the counters or the officer’s note. The lane also executes the one operation that records a delivered code, which writes the row as the owner, the one that records that the text of a code ended without going (migration 0199, D-CL14: the mark of the code that stands, for this request, with its event), and the one that gives it the number a fallback code is texted to (the vendor credential’s registered phone, for this request and while a fallback code is live; it reads neither the organisation nor the credential)',
      ),
      ...on(
        ['Order'],
        ['SELECT'],
        'the one order the envelope of a payer’s notice names (the four events of a repriced price and a corrected payer, migration 0131, Run K) and the one order the envelope of the recipient’s notice of an escalation names (migration 0155, SLICE-008, S8.23), and only as the owner inside melarc.notification_party_notice and melarc.notification_escalation_notice: the order’s code and the payer’s own new amount and, for the recipient’s envelopes, the recipient’s number, read for one send and held in memory only. The API’s own function melarc.order_change_notices also asserts this capability for one statement that reads the state of the messages of the changes the caller may read (Outbox and Notification, no destination, text or code)',
      ),
      ...on(
        ['VendorOrganization'],
        ['SELECT'],
        'the one organisation the envelope of a notice to the vendor’s business contact names (the text and the email of an escalated held parcel, migration 0155, SLICE-008, S8.23), and only as the owner inside melarc.notification_escalation_notice: the business phone for the text or the business email for the email, read for one send and held in memory only. The business contact is a place for a business notice and never for a code or a credential: the handshake’s number is still the credential’s own (migration 0073)',
      ),
      ...on(
        ['Setting'],
        ['SELECT'],
        'the key and the value of the three text-message rows (sms_enabled, sms_per_number_daily_limit, sms_daily_limit) and no other row; no write (migration 0056). It no longer reads the length of a handshake code: the length is kept with the code (migration 0073)',
      ),
    ],
    lookups:
      'Leases envelopes and messages from its own tables by state, due time and lease; reads a business table only for the one aggregate the leased envelope names, by that envelope’s identifiers',
    returns:
      'A message is made in memory from the aggregate and its template and handed to the provider; the number and the text are written nowhere, and the table keeps a masked hint and a count digest',
  },
  evidence_validation: {
    identity: 'worker',
    opener: 'The evidence validation lane of the delivery worker process',
    openedUnder: ['platform/evidence/'],
    tables: [
      ...on(
        ['Evidence'],
        ['SELECT', 'UPDATE'],
        'SELECT of the id, the state and the end of the upload window, of the records still PENDING_UPLOAD or already EXPIRED only (an update is checked against the read policy for the row it makes); UPDATE of the state, to EXPIRED, once the window has passed (S1.11, migration 0080): an abandoned capture is marked and kept, never deleted, and nothing else of a record is written',
      ),
    ],
    lookups:
      'Finds the abandoned captures in its own table by state and the end of the upload window, in bounded batches, and never reads another table',
    returns:
      'Marks a record expired and returns its identifier to nothing outside the process; no storage reference, no signed address and no byte of an object is read or written',
  },
  pickup_backstop: {
    identity: 'worker',
    opener: 'The failure backstop lane of the delivery worker process',
    openedUnder: ['platform/delivery/backstop/'],
    // Only inside melarc.failure_backstop_escalate (migration 0084): the capability role holds the EXECUTE of that function and no privilege on any table, and the policies that
    // admit the statements of the function name the capability, the owner (the function runs as the owner) and the rows it may reach.
    tables: [
      ...on(
        ['PickupRequest'],
        ['SELECT', 'UPDATE'],
        'only inside melarc.failure_backstop_escalate: SELECT of the confirmed requests and UPDATE of the moment of an escalation (escalated_at) of a confirmed request that has not been escalated and whose stop failed, and of nothing else; the guard of the request holds both rules for every writer',
      ),
      ...on(
        ['PickupStop'],
        ['SELECT'],
        'only inside melarc.failure_backstop_escalate: the stops that FAILED, to find the request whose failure has sat undecided and to say how long it has sat; no write',
      ),
      ...on(
        ['HubSetting'],
        ['SELECT'],
        'only inside melarc.failure_backstop_escalate: the value in force of stale_failure_backstop_hours of a hub and no other row; no write',
      ),
      ...on(
        ['AuditEvent'],
        ['INSERT'],
        'only inside melarc.failure_backstop_escalate: the one event pickup.request.escalated (enhanced), by SYSTEM with a null actor and the trigger BACKSTOP, about a request the same change has escalated',
      ),
    ],
    lookups:
      'Finds the confirmed requests of a hub whose stop failed longer ago than the hub’s threshold, oldest first, in bounded batches, taking the row lock with skip locked so that two lanes at once escalate a request once',
    returns:
      'The number of requests escalated, whether the batch was full, and the hubs whose threshold is missing or unusable; no identifier of a request, no note and no figure of a person leaves the function',
  },
  session_standing_check: {
    identity: 'worker',
    opener:
      'The session standing check of the delivery worker process, read by its private metrics endpoint at every read (D-09-23)',
    openedUnder: ['platform/auth/identity-administration/'],
    // Only inside melarc.sessions_outliving_access (migration 0181): the capability role holds the EXECUTE of that function and no privilege on any table, the function is read-only, and the policies that admit its
    // statements name the capability, the owner (the function runs as the owner) and the rows it may reach, and no other table (every sign-in reads the session table: migration 0156).
    tables: [
      ...on(
        ['Session'],
        ['SELECT'],
        'only inside melarc.sessions_outliving_access: the sessions nothing has ended (terminated_at is null), for their principal and the bundle they were issued from; no write',
      ),
      ...on(
        ['StaffIdentity'],
        ['SELECT'],
        'only inside melarc.sessions_outliving_access: the status and the role bundle of a staff member, to judge their unended sessions; no write',
      ),
      ...on(
        ['RiderIdentity', 'VendorAccount'],
        ['SELECT'],
        'only inside melarc.sessions_outliving_access: the riders and the vendor accounts that are not ACTIVE, and their status alone; no write',
      ),
    ],
    lookups:
      'Counts the unended sessions of each kind of principal whose person is not ACTIVE, and the unended staff sessions whose bundle is not the one the person holds, through the index of the live sessions; no row is locked',
    returns:
      'Four counts: the unended sessions of a staff member, a rider and a vendor account that is not ACTIVE, and the unended staff sessions of a bundle the person no longer holds; no identifier, name or figure of a person leaves the function',
  },
  bootstrap: {
    identity: 'provisioning',
    opener: 'The bootstrap seed and the bootstrap-resume command',
    openedUnder: ['tools/bootstrap/'],
    // Only inside the four functions of migration 0019 (melarc.bootstrap_status, seed_bootstrap_administrators, bootstrap_identity_state
    // and resume_bootstrap_identity): the provisioning identity holds no privilege on any of these tables, as it holds none on the
    // seven of the seed, and the functions run as the owner and set the capability for their own statements.
    tables: [
      ...on(
        ['StaffIdentity'],
        ['SELECT', 'INSERT'],
        'the pair, in one transaction, only inside melarc.seed_bootstrap_administrators: the insert policy admits the bootstrap shape (origin BOOTSTRAP, ACTIVE, Platform Admin, no hub, no credential, the reserved system actor as maker and checker) and nothing else; SELECT counts the table, and a row lock (no change) is admitted for a bootstrap identity',
      ),
      ...on(
        ['SetupGrant'],
        ['SELECT', 'INSERT', 'UPDATE'],
        'BOOTSTRAP_SETUP, and the resume command’s MFA_REENROLMENT, PENDING and with no issuer; UPDATE ends a PENDING grant as SUPERSEDED or EXPIRED and nothing else',
      ),
      ...on(
        ['MfaFactor'],
        ['SELECT', 'UPDATE'],
        'revoke a stale PENDING factor, with no administrator, reason or episode, and nothing else; no insert',
      ),
      ...on(
        ['AuditEvent'],
        ['INSERT'],
        'six events, by SYSTEM with a null actor, tiered as the catalogue says: staff.identity.created, staff.identity.approved, auth.mfa.revoked and the summary of a resume, auth.bootstrap.resumed (enhanced, about a StaffIdentity), auth.setup_grant.issued and auth.setup_grant.superseded (ordinary)',
      ),
      ...on(['Session'], ['SELECT'], 'that no session of the identity is live (condition 5)'),
      ...on(['Setting'], ['SELECT'], 'recovery_link_ttl_minutes and no other row, no write'),
    ],
    lookups:
      'The seeded bootstrap identities only, under the conditions of MIGRATION_AND_SEEDING.md §3.3a, which the resume function judges under the identity’s row lock; the seed counts the whole staff table, under a lock, and refuses unless it is empty',
    returns: 'The raw secret once, to the controlled channel (a custody bundle), and never logged',
  },
  policy_change: {
    identity: 'migration',
    opener:
      'The two policy-change functions of migration 0017, which run as the owner for their own statements and are executable by the migration login alone',
    // No application context is opened under it. The one directory is the TypeScript door to the functions, so that the check of
    // source text has a place where the capability may be named, should one ever be.
    openedUnder: ['platform/authorization/policy-change/'],
    tables: [
      ...on(
        ['RoleBundle', 'FixedPermissionPolicy'],
        ['SELECT', 'UPDATE'],
        'only inside melarc.change_role_bundle and melarc.change_fixed_policy, under the exclusive policy lock: the revision, the floor and (for a bundle) the name; the identity holds no privilege of its own on these tables',
      ),
      ...on(
        ['RoleBundleGrant'],
        ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
        'only inside melarc.change_role_bundle, under the exclusive policy lock: the complete new set of the grants of one bundle',
      ),
    ],
    lookups:
      'By the bundle id or the principal type the caller names, each under its exclusive advisory lock, taken before anything is read',
    returns:
      'The kind of change, the new revision and floor, and the ids of the sessions it ended; the sessions and their audit events are written under the authentication capability inside the same transaction',
  },
  collection_photo_check: {
    identity: 'api',
    opener:
      'The deferred check of a collection record, `melarc.collection_photos_check` (migration `0090`), which runs as the owner for its own statements at the end of the transaction of whoever writes a count or a photo, and which no login may execute',
    // No application context is opened under it: the database function asserts the capability for its own statements, and every policy that admits it names the owner, so a context the API
    // opened under it would reach nothing. The one directory is the evidence platform's, so that the check of source text has a place where the label may be named should one ever be.
    openedUnder: ['platform/evidence/'],
    tables: [
      ...on(
        [
          'CollectionRecord',
          'CollectionParcelPhoto',
          'ParcelPhotoException',
          'PickupStopEvidence',
          'Evidence',
          'ReasonCode',
        ],
        ['SELECT'],
        'only inside melarc.collection_photos_check, and only as the owner: the policies that admit the capability name the owner too, so the API login asserting the label reaches no row; no write',
      ),
    ],
    lookups:
      'By the identifier of the count the trigger event names (or of the count a photo names): its photos, the exception of its stop, the photos attached to its stop and the catalogue row of its reason',
    returns:
      'Nothing: the check ends quietly or refuses the transaction naming a constraint; no row leaves the function',
  },
  intake_parcel_check: {
    identity: 'api',
    opener:
      'The two deferred checks of a photo intake’s parcels, `melarc.intake_parcel_set_check` and `melarc.intake_parcel_count_check` (migration `0103`), which run as the owner for their own statements at the end of the transaction of whoever opens or moves a parcel or counts an intake, and which no login may execute',
    // No application context is opened under it: the database functions assert the capability for their own statements, and every policy that admits it names the owner, so a context the API
    // opened under it would reach nothing. The one directory is the database platform's (the door's own), so that the check of source text has a place where the label may be named should one ever be.
    openedUnder: ['platform/database/'],
    tables: [
      ...on(
        ['PickupIntake', 'IntakeParcel', 'PickupStop', 'CollectionParcelPhoto'],
        ['SELECT'],
        'only inside those two functions, and only as the owner: the policies that admit the capability name the owner too, so the API login asserting the label reaches no row; no write',
      ),
    ],
    lookups:
      'By the identifier of the intake the trigger event names (or of the intake a parcel names): its parcels, the stop of its request on its run and the links of that stop’s photos',
    returns:
      'Nothing: the check ends quietly or refuses the transaction naming a constraint; no row leaves the function',
  },
  receiving_names: {
    identity: 'api',
    opener:
      'The one function `melarc.receiving_names` (migration `0106`), which the API login may execute: it judges the caller as staff under one of the three keys that read intakes, finds the ids of the riders and officers on the intakes the caller may see, and only then asserts the capability for the one statement that reads their names, as the owner',
    // No application context is opened under it: the database function asserts the capability for its own statements, and every policy that admits it names the owner, so a context the API
    // opened under it would reach nothing. The one directory is the database platform's (the door's own), so that the check of source text has a place where the label may be named should one ever be.
    openedUnder: ['platform/database/'],
    tables: [
      ...on(
        ['StaffIdentity', 'RiderIdentity'],
        ['SELECT'],
        'only inside that function, and only as the owner: the policies that admit the capability name the owner too, so the API login asserting the label reaches no row; the function selects the identifier and the full name and no other column; no write',
      ),
    ],
    lookups:
      'By the identifiers of the riders and officers that appear on the intakes the caller may see (the rider who handed a run over, who counted, who holds the check-in, who checked a parcel in, who recorded a finding)',
    returns:
      'The display name of each such rider and officer, once, and never a phone number, an e-mail address or any other column of an identity',
  },
  vendor_eligibility: {
    identity: 'api',
    opener:
      'The one function `melarc.vendor_allowance_state_for_eligibility` (migration `0145`), which the API login may execute: it judges the caller as staff under `vendor.read` with the organisation in a hub of the grant, and only then asserts the capability for the one statement that reads the allowance state, as the owner; and, for the hold alone, `melarc.vendor_security_hold_open` (`0154`) and `melarc.vendor_booking_hold_open` (`0175`) and, for the block of a walk-in sender, `melarc.ad_hoc_sender_booking_block_open` (`0189`), each of which judges its own caller first',
    // No application context is opened under it: the database function asserts the capability for its own statement, and the policy that admits it names the owner, so a context the API opened under it
    // would reach nothing.
    openedUnder: ['platform/database/'],
    tables: [
      ...on(
        ['SecurityRiskHold'],
        ['SELECT'],
        'only inside `melarc.vendor_security_hold_open` (migration `0154`), for staff under `vendor.read`, and `melarc.vendor_booking_hold_open` (migration `0175`, D-08-13), for staff or the vendor under `pickup.request.create`, and only as the owner: whether any hold on the organisation is open, one boolean, and nothing of a hold; no write',
      ),
      ...on(
        ['AdHocSenderBlock'],
        ['SELECT'],
        'only inside `melarc.ad_hoc_sender_booking_block_open` (migration `0189`, D-08-09), for staff under `pickup.request.create` and for a hub the grant reaches, and only as the owner: whether an active block on the sender stops a booking in that hub, one boolean, and nothing of a block (not its grounds, its reason, its reach or that one exists); no write',
      ),
      ...on(
        ['VendorAccountAllowance'],
        ['SELECT'],
        'only inside that function, and only as the owner: the policy that admits the capability names the owner too, so the API login asserting the label reaches no row; the function selects the state and no other column; no write',
      ),
    ],
    lookups: 'By the identifier of the organisation the caller has just been judged to reach',
    returns:
      'The state of the allowance, `ENABLED` or `DISABLED_PREPAYMENT_ONLY`, and never who decided it, when or why',
  },
  identity_phone_check: {
    identity: 'api',
    opener:
      'The two trigger functions `melarc.rider_identity_phone_guard` and `melarc.ad_hoc_sender_phone_guard` (migration `0159`), which no login may execute: each runs as the owner for the write of a number to its own table, takes a lock on the number, and only then asserts the capability for the one statement that asks the other table whether the number is held',
    // No application context is opened under it: the database functions assert the capability for their own statement, and the policies that admit it name the owner, so a context the API opened under it
    // would reach nothing.
    openedUnder: ['platform/database/'],
    tables: [
      ...on(
        ['RiderIdentity', 'AdHocSender'],
        ['SELECT'],
        'only inside those two trigger functions, and only as the owner: the policies that admit the capability name the owner too, so the API login asserting the label reaches no row; the statement is an existence test and selects no column of the row; no write',
      ),
    ],
    lookups:
      'By the phone number the write names: whether a rider that is not rejected (for a sender’s write) or an ad-hoc sender (for a rider’s write) holds it',
    returns:
      'Nothing: the trigger ends quietly or refuses the write as `VALIDATION_FAILED`; no row leaves the function',
  },
  rider_standing_check: {
    identity: 'api',
    opener:
      'The one function `melarc.rider_holds_run` (migration `0162`), which the API login may execute: it judges the caller as staff under a key under which the record of a rider is read and answered (the roster’s, the maker’s, the checker’s and the four of its standing), for a rider the caller’s own read shows, and only then asserts the capability for the one statement that asks whether that rider holds the custody of a run that is in progress (the assigned rider, or the receiver of the latest completed handover)',
    // No application context is opened under it: the database function asserts the capability for its own statement, and the policy that admits it names the owner too, so a context the API opened under it
    // would reach nothing.
    openedUnder: ['platform/database/'],
    tables: [
      ...on(
        ['PickupManifest'],
        ['SELECT'],
        'only inside that function, and only as the owner: the policy that admits the capability names the owner too, so the API login asserting the label reaches no row, and it admits the runs in progress and no other; the statement is an existence test and selects no column of the run; no write',
      ),
      ...on(
        ['RunCustodyHandover'],
        ['SELECT'],
        'only inside that function, and only as the owner: the policy that admits the capability names the owner too, so the API login asserting the label reaches no row, and it admits the completed handovers and no other (who holds a run is who received it last, `melarc.run_custody_holder`); the statement selects no column of a handover; no write',
      ),
    ],
    lookups: 'By the identifier of the rider the caller has just been shown',
    returns:
      'One boolean: whether the rider holds the custody of a run in progress, and nothing of the run or of a handover (its code, its stops, its parcels, its day, who handed it over)',
  },
  run_custody_check: {
    identity: 'api',
    opener:
      'The one function `melarc.run_custody_parcels_taken` (migration `0182`, SLICE-001 Stage 5, 1c; D-CL2), which the API login may execute and the guard of a run calls: it judges the caller first, the run being one the caller’s own read shows, and only then asserts the capability for the one statement that asks whether a completed custody handover of the run recorded parcels taken, whichever party took them',
    // No application context is opened under it: the database function asserts the capability for its own statement, and the policy that admits it names the owner too, so a context the API opened under it
    // would reach nothing.
    openedUnder: ['platform/database/'],
    tables: [
      ...on(
        ['RunCustodyHandover'],
        ['SELECT'],
        'only inside that function, and only as the owner: the policy that admits the capability names the owner too, so the API login asserting the label reaches no row, and it admits the completed handovers and no other; the statement is an existence test and selects no column of a handover; no write',
      ),
    ],
    lookups: 'By the identifier of the run the caller has just been shown',
    returns:
      'One boolean: whether a completed custody handover of the run took parcels, and nothing of a handover (who gave, who took, how many, when)',
  },
  vendor_suspension: {
    identity: 'api',
    opener:
      'The one function `melarc.create_vendor_suspension_holds` (migration `0150`), which the API login may execute: it judges the caller as staff under `vendor.suspension.create`, for the open suspension the caller has just made in their hubs, and only then asserts the capability for the two statements that read the vendor’s orders and write their holds',
    // No application context is opened under it: the database function asserts the capability for its own statements, and every policy that admits it names the owner, so a context the API opened under it
    // would reach nothing.
    openedUnder: ['platform/database/'],
    tables: [
      ...on(
        ['Order'],
        ['SELECT'],
        'only inside that function, and only as the owner: the policy that admits the capability names the owner too, so the API login asserting the label reaches no row; no write',
      ),
      ...on(
        ['VendorSuspensionHold'],
        ['SELECT', 'INSERT'],
        'only inside that function, and only as the owner: one `HELD` row for each non-terminal order of the suspended vendor, with no decision; no update and no delete',
      ),
    ],
    lookups: 'By the vendor organisation of the open suspension the caller has just made',
    // `melarc.vendor_hold_hub` (migration 0153) opens the same capability for staff under `vendor.held_parcel.decide` or `.escalate` and returns the hub of one held item, and no other column.
    returns:
      'The number of holds made, and nothing of an order; or the hub of one held item (`melarc.vendor_hold_hub`), and no other column',
  },
  recipient_call: {
    identity: 'api',
    opener:
      'The one function `melarc.record_recipient_call` (SLICE-002, task B1, migration `0194`), which the API login may execute: it judges the caller first, as the caller (staff under `dispatch.recipient_confirmation.work` for an order of the hubs of the grant, or the rider who holds the call on a `DRAFT` run), writes the call’s own records as the caller, and only then asserts the capability for the statements that read the order and clear it for dispatch',
    // No application context is opened under it: the database function asserts the capability for its own statements, and every policy that admits it names the owner, so a context the API opened under it
    // would reach nothing.
    openedUnder: ['platform/database/'],
    tables: [
      ...on(
        ['Order'],
        ['SELECT', 'UPDATE'],
        'only inside that function, and only as the owner: the policies that admit the capability name the owner too, so the API login asserting the label reaches no row; the update moves `fulfilment_state` from `AWAITING_RECIPIENT_CONFIRMATION` to `READY_FOR_DISPATCH` and nothing else, as the order’s guard holds',
      ),
      ...on(
        ['OrderTermsChange', 'RecipientConfirmation'],
        ['SELECT'],
        'only inside that function, and only as the owner: the place in force, and the confirmation the order’s guard reads; no write',
      ),
    ],
    lookups: 'By the order the caller named and was judged to reach',
    returns:
      'What the call made (the attempt, the states before and after, the order’s state, the request) and the number dialled for the attempt row, never in an audit event',
  },
  delivery_card: {
    identity: 'api',
    opener:
      'The one function `melarc.delivery_cards` (SLICE-002, task B1, migration `0194`), which the API login may execute: it finds, as the caller, the orders whose confirmation the caller reads, and only then asserts the capability for the one statement that reads the card of those orders',
    // No application context is opened under it: the database function asserts the capability for its own statement, and every policy that admits it names the owner, so a context the API opened under it
    // would reach nothing.
    openedUnder: ['platform/database/'],
    tables: [
      ...on(
        [
          'Order',
          'OrderTermsChange',
          'DeliveryCommitment',
          'VendorOrganization',
          'AdHocSender',
          'IntakeParcel',
        ],
        ['SELECT'],
        'only inside that function, and only as the owner: the policies that admit the capability name the owner too, so the API login asserting the label reaches no row; no write',
      ),
    ],
    lookups: 'By the orders of the confirmations the caller reads',
    returns:
      'The call card (openapi.yaml `DeliveryCard`), never the price, its components, the sender’s portion, the declared value or the carrier’s cost',
  },
};

/**
 * Whether the capability may be opened over a connection that runs as `role`. The role is the one the database
 * reports (`current_user`), compared exactly: no prefix, no case folding, and nothing for a role that is missing.
 */
export function capabilityPermittedFor(
  capability: TaskCapability,
  role: string | null | undefined,
): boolean {
  return (
    typeof role === 'string' && IDENTITY_ROLES[CAPABILITY_ACCESS[capability].identity] === role
  );
}
