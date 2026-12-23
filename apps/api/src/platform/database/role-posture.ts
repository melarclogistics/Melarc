import {
  API_RUNTIME_ROLE,
  PROVISIONING_ROLE,
  WORKER_NOTIFICATION_ROLE,
  WORKER_DELIVERY_DAY_END_ROLE,
  WORKER_PICKUP_BACKSTOP_ROLE,
  WORKER_RUNTIME_ROLE,
  WORKER_SESSION_STANDING_CHECK_ROLE,
  WORKER_DELIVERY_STATE_GAUGES_ROLE,
} from './technical-roles.js';

/**
 * What a runtime login may not be or hold (SECURITY_DESIGN.md §14.6, "What the API's posture check inspects"), asked of
 * the catalogue. One query serves the readiness check of the connected login (`DatabaseService.check`) and the catalogue
 * check of the named logins (`catalog-invariants.ts`), so the two cannot come to disagree about what is unsafe.
 *
 * A flag is a fact that makes row-level security bypassable or removable by the login, or makes the context it reads not
 * the application's to decide:
 *
 * - the attributes `rolsuper`, `rolbypassrls`, `rolcreatedb`, `rolcreaterole` and `rolreplication`;
 * - membership of a predefined `pg_*` role (`has_predefined_role`), or of any role that has an attribute above or can log
 *   in (`member_of_unsafe_role`); a grant-set role such as a worker capability is neither;
 * - a `melarc.*` setting stored on the role or the database (`has_stored_context`), which would be a context no
 *   transaction set;
 * - owning the database, an object (table, view, sequence, index), a schema or a function, directly or through
 *   membership (`owns_database`, `owns_objects`, `owns_schema`, `owns_function`): an owner can alter or drop a policy or
 *   replace an accessor;
 * - `CREATE` on the database or on any schema, however granted (`can_create_in_database`, `can_create_in_schema`): what
 *   it creates, it would own;
 * - `EXECUTE` on a `SECURITY DEFINER` function that an approved migration did not grant it (`can_execute_definer`): such
 *   a function runs with its owner's powers. `APPROVED_DEFINER_EXECUTE` lists the grants a reviewed migration made, per
 *   role, as `schema.function`; adding to it is a reviewed change.
 *
 * A privilege counts when the login holds it, when it inherits it, **and when it can acquire it by becoming a role it is a
 * member of**. A membership granted `WITH INHERIT FALSE, SET TRUE` gives the member none of the role's privileges as they
 * stand (`has_schema_privilege(login, ...)` is false) and lets it `SET ROLE` to the role and have all of them. So the three
 * privilege flags above, like the ownership flags, are asked of every role the login is a member of, directly or through
 * others (`pg_has_role(login, role, 'MEMBER')`, which is true whatever the INHERIT and SET options): a grant-set role that holds
 * no such privilege (the worker's capability role) is not a finding however the membership is granted, and one that holds
 * any of them is, however the membership is granted. This is deliberately wider than what a login can reach today: a
 * membership with neither option reaches nothing yet, and is refused all the same, because a later `GRANT ... SET` would
 * silently change that.
 *
 * The query returns booleans, and a flag that is not exactly `false` is unsafe: an inspection that did not say is not a
 * clean bill.
 */
export const POSTURE_FLAGS = [
  'rolsuper',
  'rolbypassrls',
  'rolcreatedb',
  'rolcreaterole',
  'rolreplication',
  'has_predefined_role',
  'member_of_unsafe_role',
  'has_stored_context',
  'owns_database',
  'owns_objects',
  'owns_schema',
  'owns_function',
  'can_create_in_database',
  'can_create_in_schema',
  'can_execute_definer',
] as const;

export type PostureFlag = (typeof POSTURE_FLAGS)[number];

/**
 * The `SECURITY DEFINER` functions each role may execute, as `schema.function`, because a reviewed migration granted it. Today that
 * is the provisioning login and the two seed functions of migration 0005 (the initialization of the reference data, once, and the
 * test-only reason fixtures): they are the only way that login writes the reference tables, and it holds no privilege on the tables.
 * And the one function of migration 0017 that the seed takes its policy locks with (`melarc.lock_policy_keys`, S0.27): it takes the
 * exclusive advisory locks of the bundles and the fixed policies named, in the canonical order, and reads and writes no table. The
 * change functions of the same migration are on no line: only the migration login, which is not a runtime identity, may execute them.
 * And the API runtime and two functions: the one of migration 0016 that reads a credential hash for the authentication capability, and
 * the one of migration 0027 that gives a staff read the second-factor facts of the identities its scope shows (and nothing else of the
 * factor, grant and delivery tables). The workers are on no line but one (the notification capability's, for the one operation that
 * records a delivered code), so EXECUTE on any other definer is a finding for them, and for the API runtime on any other.
 */
export const APPROVED_DEFINER_EXECUTE: Readonly<Record<string, readonly string[]>> = {
  [PROVISIONING_ROLE]: [
    'melarc.initialize_reference_data',
    'melarc.add_reason_fixtures',
    'melarc.lock_policy_keys',
    // The bootstrap seed and the resume command (migration 0019, S0.30): the only way the provisioning login reaches the identity,
    // grant, factor and audit tables, which it holds no privilege on.
    'melarc.bootstrap_status',
    'melarc.seed_bootstrap_administrators',
    'melarc.bootstrap_identity_state',
    'melarc.resume_bootstrap_identity',
    // The non-production vendor fixture (migration 0034, S0.47; MIGRATION_AND_SEEDING.md section 4b): the only way that login reaches the
    // vendor tables, which it holds no privilege on. One organisation, account and credential with no secret, refused while one exists.
    'melarc.add_vendor_fixture',
    // The non-production rider fixture (migration 0040, S0.53; MIGRATION_AND_SEEDING.md section 4a): the only way that login reaches the
    // rider tables. Two or more ACTIVE riders of the reserved +999 range with no PIN and no device, refused while one exists.
    'melarc.add_rider_fixture',
    // The launch hub's service zones and settings (migration 0042, S1.4; MIGRATION_AND_SEEDING.md section 4): once, refused while any
    // of the three tables holds a row. The only way that login reaches them.
    'melarc.seed_hub_configuration',
  ],
  // The one way to read the credential hash of a staff identity (migration 0016): the runtime has no SELECT on the column, and the
  // function refuses any context but a SYSTEM one under the authentication capability.
  // And the facts of a staff identity's second factor (migration 0027, F02 of the audit of 22 October 2026): for a staff read of
  // `staff.read` in one snapshot, or the authentication capability; it returns facts and no secret, hash, token or record identifier.
  // And the facts of one identity a mutation reads under the identity's lock (migration 0029, S0.36; extended in 0030, S0.37): for a STAFF
  // context under `staff.identity.approve` or `staff.mfa.reset` at READ COMMITTED, in the caller's scope; the same closed list of facts.
  // And the two authentication-only readers of a secret column (migration 0031, F01 of the audit of 23 October 2026): the session row
  // of a token hash (`melarc.session_by_token_hash`) and the sealed seed of one factor (`melarc.mfa_factor_sealed_seed`). The runtime
  // login holds no SELECT on `session.token_hash`, `session.bundle_snapshot` or `mfa_factor.secret_*`; each function answers only a
  // SYSTEM context under the authentication capability, and the seed reader only the factor's own identity.
  // And the two readers of the hash of a trusted browser (migration 0033, the Product Owner's instruction of 25 October 2026): the runtime
  // login cannot select `trusted_browser.token_hash`, so the sign-in uses a credential through `melarc.use_trusted_browser` (the
  // authentication capability alone: valid means not removed, unexpired, the identity active and the factor and generation as bound) and
  // a list recognises the browser asking through `melarc.trusted_browser_id_for` (that capability, or a staff context for its own
  // identity). `melarc.staff_locked_facts` admits `staff.session.revoke` from the same migration.
  // And the four readers of the vendor tables (migration 0034, S0.47): the hash of a vendor's shared secret and the browser a credential
  // belongs to (`melarc.vendor_secret_hash`, `melarc.vendor_device_by_credential`: the authentication capability alone; the runtime cannot
  // select either hash), the credential facts a staff read of `vendor.read` is given in one snapshot (`melarc.vendor_credential_facts`:
  // booleans, the channel's name and the generation, never an address or a hash), and the facts and the one destination an administrative
  // act reads under the credential's lock (`melarc.vendor_locked_facts`: `vendor.organization.approve` or `vendor.credential.recover` at
  // READ COMMITTED, in the caller's scope).
  [API_RUNTIME_ROLE]: [
    'melarc.staff_credential_hash',
    'melarc.staff_reset_facts',
    'melarc.staff_locked_facts',
    'melarc.session_by_token_hash',
    'melarc.mfa_factor_sealed_seed',
    'melarc.use_trusted_browser',
    'melarc.trusted_browser_id_for',
    'melarc.vendor_secret_hash',
    'melarc.vendor_device_by_credential',
    'melarc.vendor_credential_facts',
    'melarc.vendor_locked_facts',
    // And the three readers of the rider tables (migration 0040, S0.53): the hash of a rider's PIN and the key of a rider's active device
    // (`melarc.rider_pin_hash`, `melarc.rider_active_device`: the authentication capability alone; the runtime cannot select either), and
    // the facts an act reads under a rider's lock (`melarc.rider_locked_facts`: `staff.device.register`, `staff.device.reregister` and
    // `staff.device.revoke` at READ COMMITTED, in the caller's scope).
    'melarc.rider_pin_hash',
    'melarc.rider_active_device',
    'melarc.rider_locked_facts',
    // And the two narrow operations of the rider's count (migration 0068, S1.26; OB-S1-53): the direction of a handshake for a stop the rider has
    // arrived at (`melarc.collection_handshake_type`: one word, never a row of the request) and the promotion of an individual sender by a count the
    // rider recorded (`melarc.promote_collected_sender`: the one change, its event in the same change, and the sender's identifier). Each answers the
    // key `pickup.collection.confirm` of a rider alone; the policies of the request, the sender and the promotion's event admit that key only to a
    // statement that runs as the owner, which is a statement inside these two, so the rider's context reads no request and no sender, the login holds
    // no right to update a sender, and no statement of the login writes the promotion's event.
    'melarc.collection_handshake_type',
    'melarc.promote_collected_sender',
    // And the five operations of the collection handshake (migration 0070, S1.27): the code asked for by the rider that counted the stop
    // (`melarc.handshake_issue`), a code entered by the vendor or by the rider (`melarc.handshake_verify`), the SMS fallback
    // (`melarc.handshake_sms_fallback`), and the officer's override and manual resolution (`melarc.handshake_override`,
    // `melarc.handshake_resolve`). Each answers the key of its own act and the kind of principal that holds it, takes the lock of the stop first, and
    // writes the handshake, the close of the stop, the envelope for the notification lane and the events in one change; the policies of those tables
    // admit the keys only to a statement that runs as the owner, which is a statement inside these functions, so the login can write none of them.
    'melarc.handshake_issue',
    'melarc.handshake_verify',
    'melarc.handshake_sms_fallback',
    'melarc.handshake_override',
    'melarc.handshake_resolve',
    // And the one operation of a vendor's dispute of a collection (migration 0071, S1.29): it raises the reconciliation item, sets the handshake `DISPUTED` and
    // writes the event in one change, for the vendor whose pickup it is. The policies of the item, the handshake and the ledger admit the vendor's key only to a
    // statement that runs as the owner, which is a statement inside this function.
    'melarc.dispute_collection',
    // And the one read of a hub's door wait for the rider's failure key (migration 0073): the stop's guard asks it when a vendor-unavailable failure is reported, and the
    // application asks it to say when the report is allowed. It answers that key alone and reads the one setting; a hub that has none is a refusal, and no wait is invented.
    'melarc.rider_door_wait_minutes',
    // And the one derivation of the scope of the evidence of a stop (migration 0080, S1.11): the hub and the vendor organisation of a record about a pickup stop, asked by the
    // evidence guard when the rider that reports the stop's failure declares it. It answers that rider under that key, for a stop it has arrived at on a run in progress that is
    // assigned to it, and no other caller; the scope is derived and never given.
    'melarc.evidence_pickup_stop_scope',
    // And the two envelopes of the rider's acts (the migration `rider_act_envelopes`, S1.28 and OB-S1-51): the outbox envelope of a failure the calling rider has just reported
    // (`melarc.failure_envelope`, key `pickup.failure.report`) and of a short count it has just recorded (`melarc.shortfall_envelope`, key `pickup.collection.confirm`). Each
    // answers that key of a rider alone, for a stop of this rider's that the database shows to have been failed or counted short in the caller's own transaction, and reads
    // every member of the envelope from that stop; the policies of the outbox admit these two events only to a statement that runs as the owner, which is a statement
    // inside these functions, so the login can write neither envelope itself.
    'melarc.failure_envelope',
    'melarc.shortfall_envelope',
    // And the envelope of a count ABOVE the booking (migration 0099, D-D5): the mirror of the short count's, for a stop whose record the calling rider has just made OVER, under the same key,
    // naming the number of parcels over the booking; the outbox's policy for it admits only a statement that runs as the owner, which is a statement inside this function.
    'melarc.over_count_envelope',
    // And the one operation of Ops's exception for the day the camera fails (migration 0088, D-A10): an officer of the stop's hub holding `pickup.handshake.override` lets a
    // stop's count through without parcel photos, once, before the count, with a note. It answers that key of a staff member alone and takes the stop's lock first; the
    // policy of the table admits the write only to a statement that runs as the owner, which is a statement inside this function, so the login can write no exception itself.
    'melarc.authorise_parcel_photo_exception',
    // And the two operations of the receiving side that the application's login cannot do itself, because it cannot read `rider_declared_count` (migrations 0093 and 0094, S1.32 and S1.33;
    // OB-S1-92): the read of what a counted intake carries beyond the columns it can read (`melarc.hub_intake_after_count`: the declaration and the photos of the parcels counted at the door,
    // only for an intake past `AWAITING_COUNT`, only for staff under `hub.read` or `hub.intake.count`, only the intakes the policies of the tables show that context; any other context is
    // refused), and the commit of the physical count (`melarc.commit_blind_count`: staff under `hub.intake.count` alone; it makes the comparison with the declaration and the System's move, as
    // the owner, in the one change; the policy that admits the write names the owner, so the login can write no count itself).
    'melarc.hub_intake_after_count',
    'melarc.commit_blind_count',
    // And the two operations of the findings of an intake (migration 0096, S1.34): the receiver's recording of a condition (`melarc.record_intake_condition`, staff under `hub.intake.count` alone) and Senior
    // Ops's adjudication of a discrepancy (`melarc.adjudicate_discrepancy`, staff under `hub.osd.adjudicate` alone). Each writes the finding and moves the intake, as the owner, in the one change; the policies of
    // the finding and of the intake that admit the write name the owner, so the login can write neither.
    'melarc.record_intake_condition',
    'melarc.adjudicate_discrepancy',
    // And the operation that opens a photo intake's parcels with the hub handover (migration 0103, Run D, S1.35b): the rider that hands the run over, under the key of the handover alone, for an
    // intake of its own that its transaction opened, one parcel for each door photo of the stop in the order the photos were attached. The policy that admits the write names the owner, so the
    // login can write no parcel itself, and the set is judged again at the end of the transaction.
    'melarc.open_intake_parcels',
    // And the four acts of the check-in of a photo intake's parcels and of the senior's correction (migration 0104, Run D, S1.35b): the tap, the untap, the voiding of an extra and the finding of a
    // missing parcel (`melarc.record_parcel_arrival`), the finishing of a vendor (`melarc.finish_check_in`) and the extra at the hub (`melarc.add_extra_parcel`), each for staff under `hub.intake.count`
    // alone, and the correction of a count or a check-in (`melarc.correct_intake_count`) for staff under `hub.osd.adjudicate` alone. Each takes the intake's lock first, writes the parcels and the count
    // as the owner, in the one change, and answers what the application writes its events from; the policies of the parcel and of the intake that admit the write name the owner, and the guards of
    // both hold the machine for every writer, so the login can write neither.
    'melarc.record_parcel_arrival',
    'melarc.finish_check_in',
    'melarc.add_extra_parcel',
    'melarc.correct_intake_count',
    // And the one read of the names of the receiving side (migration 0106, Run D, S1.35b, OB-S1-106): the display names of the vendor, the rider and the officers of the intakes the caller may see, for staff
    // under one of the three keys that read intakes and nobody else, never a phone number. It reads the identity tables under the capability `receiving_names`, as the owner, for the one statement that
    // does, and every policy that admits the capability names the owner too, so the login can read no identity itself.
    'melarc.receiving_names',
    // And the one derived answer of a vendor's eligibility (migration 0145, SLICE-008, S8.17): the state of the account allowance for staff under `vendor.read` whose hub reaches the organisation, read as the owner under the capability `vendor_eligibility` and never a row of the allowance.
    'melarc.vendor_allowance_state_for_eligibility',
    // And the holds of a suspension (migration 0150, SLICE-008, S8.21): one hold for each non-terminal order of the suspended vendor, written for staff under `vendor.suspension.create` and for the open suspension they have just made, as the owner
    // under the capability `vendor_suspension` for the two statements that read the orders and write the holds.
    'melarc.create_vendor_suspension_holds',
    // And the hub of a held item (migration 0153): told to the officers who decide or escalate held items, so that an item of another hub is refused as the criterion says and not told as one that does not exist.
    'melarc.vendor_hold_hub',
    // And whether a vendor is under a security hold, as an effect on its eligibility (migration 0154, S8.26): one boolean for staff under `vendor.read`, read as the owner under the capability `vendor_eligibility`, never a hold.
    'melarc.vendor_security_hold_open',
    // And the same fact for a booking (migration 0175, D-08-13): one boolean for staff or the vendor under `pickup.request.create`, for an organisation of the staff member's hubs or the vendor's own,
    // read as the owner under the capability `vendor_eligibility`, never a hold; the booking refuses on it without saying why.
    'melarc.vendor_booking_hold_open',
    // And whether a walk-in sender is blocked from booking in a hub (migration 0189, D-08-09): one boolean for staff under `pickup.request.create`, for a hub the grant reaches, read as the owner under the capability
    // `vendor_eligibility`, never a block; the booking refuses on it without saying why.
    'melarc.ad_hoc_sender_booking_block_open',
    // And the notices of an escalation (migration 0155, SLICE-008, S8.23): the envelope for the vendor's business contact and, where a delivery attempt had already started, for the recipient, written for Platform Admin under `vendor.held_parcel.escalate`, in the transaction of the escalation and for the item it has just escalated.
    'melarc.record_escalation_notices',
    // And the three reads of the receiving side that need a manifest's code, a vendor's name and the parcels of an open case (migration 0107, Run D, S1.35b): the queue by run and its count (one function), the
    // missing parcels and their count (one function) and the codes of the runs an answer names. Each is for staff under one of the three keys that read intakes and nobody else.
    'melarc.receiving_runs',
    'melarc.missing_parcels',
    'melarc.receiving_run_codes',
    // And the three operations of an itemization (migration 0110, S1.36): what an order is made from (`melarc.itemization_source`: the intake's hub, the place its request was collected at, whether the
    // booking acknowledged the liability cap and the moment custody passed, for staff under `hub.intake.itemize` alone), the order and its first commitment (`melarc.itemize_order`: the same key, the intake's
    // lock first, the owner writes both in the one change, freezes the price of a parcel that has arrived and moves the intake to ITEMIZING) and the confirmation of the orders that waited for a parcel
    // (`melarc.freeze_orders`: staff under `hub.intake.count` or `hub.osd.adjudicate`, once the act that committed the arrival is made). The policies that admit the writes name the owner, and the
    // guards of both tables hold what an order and a commitment are for every writer, so the login can write neither.
    'melarc.itemization_source',
    'melarc.itemize_order',
    'melarc.freeze_orders',
    // The close of an intake (migration `0112`, S1.38): the facts the officer judges first and the close itself (staff under `hub.intake.close` or `hub.intake.close_exception`, the intake locked, its guard holding
    // the parity, the unpriced orders and the exception for every writer), and the vendor's summary of a closed intake (a vendor or staff under `pickup.read`, nothing but what a vendor may know).
    'melarc.intake_close_facts',
    'melarc.close_intake',
    'melarc.intake_summary',
    // The reopen of a closed intake (migration `0191`, D-CL9): staff under `hub.intake.reopen`, the intake locked, the record of the close it undoes appended and its guard holding the rest for every writer.
    'melarc.reopen_intake',
    // The payer correction and the payer edit (migration `0113`, S1.39): the portion of a locked price an arrangement gives the sender (immutable, the arithmetic of the freeze), the request and the decision of a
    // correction (staff under `pricing.correction.create` and `pricing.correction.approve`, the order locked first, the guards of the table and of the order holding every rule), and the edit of a request's payer
    // arrangement before the freeze (a vendor or staff under `pickup.request.create`).
    'melarc.payer_portion',
    'melarc.request_payer_correction',
    'melarc.decide_payer_correction',
    'melarc.amend_request_payer',
    // The terms in force of a confirmed order and the change of them (migration `0129`, S1.39g): the arrangement, the price and the terms in force that every authorized read and the commercial gate call (run as the owner since migration `0133`, under the policies of the tables they read; for a vendor they tell the public route and never the address, and the page of adjustments tells nothing but the public members), the
    // terms the rules give for a route and a price, and the request and the decision of a change (staff under the key of its kind, the order locked first, the guards of the table and of the order holding every rule).
    'melarc.order_payer_arrangement',
    'melarc.order_price_in_force',
    'melarc.order_terms_in_force',
    'melarc.order_terms_adjustments',
    'melarc.order_terms_proposed',
    'melarc.request_order_terms_change',
    'melarc.decide_order_terms_change',
    'melarc.terms_change_names',
    // What became of the notices of a change (migration `0131`, Run K): for staff under the keys of the corrections, the state of each message an approval made, never a destination or a text (read-only).
    'melarc.order_change_notices',
    // The reads of Stage 7's worklist (migration `0114`): the parcels and orders of an intake with no price (`melarc.intake_worklist`) and the counts of the whole intake (`melarc.intake_progress`), for staff
    // under `hub.read`; what a close would find (`melarc.intake_closure_assessment`, staff under the keys of the close); the names of the officers on the corrections a reader may see
    // (`melarc.correction_names`, staff under the keys of the correction, for the one statement that reads the names under the capability of `0106`).
    'melarc.intake_worklist',
    'melarc.intake_progress',
    'melarc.intake_closure_assessment',
    'melarc.correction_names',
    // The controlled changes of an order (migration `0115`): the correction of an order before its price freezes (`melarc.amend_order`, staff under `hub.intake.itemize`: the intake locked first and the order second, the
    // record of the amendment written first and demanded by the guards), the reversal of a mistaken arrival (`melarc.reverse_order_arrival`, staff under `hub.osd.adjudicate`: the record of the reversal beside the move of the
    // order, the parcel and the intake) and the payer arrangement resolved into portions for the preview (`melarc.payer_preview`, read-only, staff under `hub.intake.itemize`).
    'melarc.amend_order',
    'melarc.reverse_order_arrival',
    'melarc.payer_preview',
    // The review of 20 November 2026 (migration `0118`): the lock the service takes on the request's payer arrangement before it calculates who pays (`melarc.hold_request_payer`, staff under `hub.intake.itemize`:
    // the lock the freeze takes, for share), and the condition the guard of the order applies to the evidence an order cites, asked before the order is made (`melarc.evidence_citable`, read-only, staff under the same key).
    'melarc.hold_request_payer',
    'melarc.evidence_citable',
    // The intakes closed with the approved exception that still have work left (`melarc.closed_intake_exceptions`, read-only, staff under `hub.intake.close_exception`).
    'melarc.closed_intake_exceptions',
    // What a vendor is told of the parcel of its own order (migration `0122`, D-S7-4): the state, for the vendor of the order alone, under `pricing.read` (read-only).
    'melarc.vendor_order_parcel_state',
    // Whether a vendor waits for a senior officer (migration `0123`, D-S7-7): the reason, for staff under `hub.read` (read-only).
    'melarc.intake_senior_needed',
    // The correction of the recipient of a confirmed order (migration `0124`, D-S7-1): the act, for staff under `hub.intake.itemize`, and the proof helper the guard of the order asks, which the runtime login's update fires.
    'melarc.correct_order_recipient',
    'melarc.order_recipient_corrected_here',
    // The mark of a parcel the officer is waiting on the vendor's details for (migration `0126`, D-S7-12): the act, for staff under `hub.intake.itemize` (the vendor's intake locked first; the guard of the table holds every rule).
    'melarc.set_parcel_vendor_wait',
    // The choice of the delivery channel of a vendor's credential at the approval of its application (migration `0137`, S8.6): the act, for staff under `vendor.organization.approve` at READ COMMITTED, for the one account the
    // transaction has locked (`melarc.vendor_locked_facts`), and only while the application is pending; it answers `false` and writes nothing for a kind the account never registered. The credential is the authentication capability's alone,
    // so the function runs as the owner for the one statement that writes the column, and the login holds no privilege on it.
    'melarc.choose_vendor_delivery_channel',
    // The names of the maker and the decider of the vendor applications the caller may see (migration `0140`, S8.9): for staff under `vendor.read`, `vendor.organization.create` or `vendor.organization.approve`, read-only; the identities are
    // read under the capability of `0106` for the one statement, and nothing but a name comes back.
    'melarc.vendor_organization_names',
    // The names of the maker and the decider of the rider applications the caller may see (migration `0158`, SLICE-009, S9.5): for staff under `dispatch.read`, `staff.identity.create` or `staff.identity.approve` (and, from `0162`, the four keys of a rider's
    // standing), read-only; the identities are read under the capability of `0106` for the one statement, and nothing but a name comes back. Which caller is shown an application is the use case's (`staff.identity.approve` reaching the rider's hub).
    'melarc.rider_application_names',
    // Whether a rider holds a pickup run in progress (migration `0162`, SLICE-009, S9.14; D-09-06): for staff under a key under which the record of a rider is read and answered (`dispatch.read`, `staff.identity.create`, `staff.identity.approve` and the four keys of a rider's standing), for a rider the caller's own read shows; one boolean, read under the capability
    // `rider_standing_check` for the one existence test, and nothing of a run comes back.
    'melarc.rider_holds_run',
    // Which runs a rider's standing leaves Ops to resolve (migration `0166`, SLICE-009, S9.17): the same keys and the same guard as `rider_holds_run`, for the one rider the caller's own read shows, as `SYSTEM` under `rider_standing_check` for the one statement that reads the runs and their completed handovers; references only (the run, its state, its hub, its day), never a stop, a parcel or a vendor, and the application names a run only to a reader of it.
    'melarc.rider_standing_runs',
    // Whether a custody handover of a run took parcels, whichever party took them (migration `0182`, SLICE-001 Stage 5, 1c; D-CL2): for a caller whose own read shows the run (the acts that complete a run, and the guard of
    // the run, which calls it), one boolean, read under the capability `run_custody_check` for the one existence test over the completed handovers; nothing of a handover comes back.
    'melarc.run_custody_parcels_taken',
    // The cleanup a rejection owes (migration `0142`, state-machines.md section 24): under `vendor.organization.approve`, for the one account the transaction has locked and an organisation that is rejected in it, the outstanding setup grants and recovery requests of the account end and the delivery jobs of its links are cancelled, as the authentication capability alone may.
    'melarc.end_vendor_outstanding_credentials',
    // What a suspension and an offboarding of a staff member judge (migration `0164`, SLICE-009, Milestone C): under `staff.suspension.create` or `staff.identity.offboard`, for the one identity the transaction has locked, only counts come back: whether the target is a Platform Admin
    // (a grant of `staff.mfa.reset` at tier `P`), how many others are active, and, for a bootstrap administrator, the successors that meet each of the five conditions of MIGRATION_AND_SEEDING 3.4 as a cumulative filter. Read as the authentication capability, as `melarc.staff_locked_facts` reads.
    'melarc.staff_standing_facts',
    // The cleanup an offboarding owes (migration `0164`, state-machines.md section 13.3): under `staff.identity.offboard`, for the one identity the transaction has locked and offboarded in it, the outstanding setup grants and recovery requests of the identity end and the messages that carry them are cancelled with their payload erased, as the authentication capability alone may.
    'melarc.end_staff_outstanding_credentials',
    // The permission-review history of a person's bundle changes with both bundles, both officers and the reason by name (migration `0168`, SLICE-009, Milestone D, state-machines.md section 28): read as the caller under `staff.read` or the key of either act, for the changes of a person the caller's scope shows, and the officers' names as the system under the capability of 0106 for the ids those changes name and no other column; no free text is in the answer.
    'melarc.staff_bundle_changes',
    // Whether a person holds a proven authenticator, for the guard of the bundle change (migration `0170`, the review of 6 December 2026, finding 1): under `permission.bundle.approve` and for the one identity the transaction has locked, one boolean, read as the authentication capability and nothing else.
    'melarc.staff_has_active_factor',
    // Whether the current rider holds the call of an order (migration `0172`, SLICE-002, task A2; the Product Owner's ruling A of 6 December 2026): the order is on an unreleased stop of a run assigned to that rider and not ended, a draft
    // included, read as the owner because the rider cannot read its own draft; one boolean, false for any principal but a rider, and nothing of a run or a stop comes back. The policies of the confirmation and the attempt ask it.
    'melarc.rider_holds_call',
    // The call card (migration `0194`, SLICE-002, task B1; openapi.yaml `DeliveryCard`): for the orders whose confirmation the caller reads (staff by hub under a key of the dispatch domain, the rider who holds the call), the card's fields read live from
    // the order as `SYSTEM` under `delivery_card` for the one statement; never the price, its build-up, the declared value or anything of another order.
    'melarc.delivery_cards',
    // The recipient's call before dispatch (migration `0194`, SLICE-002, task B1; `recordConfirmationAttempt`): under `dispatch.recipient_confirmation.work`, staff for an order of the caller's hubs or the rider who holds the call on a draft; the call's own
    // records written as the caller, the order read and cleared for dispatch as `SYSTEM` under `recipient_call`; every refusal names its code and nothing is written by a refused call.
    'melarc.record_recipient_call',
    // The planning of a delivery run (migration `0203`, SLICE-002, task C1): each judges the caller as the caller (staff, the exact key, the hub) and writes, where it writes, as the caller; the orders are read as `SYSTEM` under
    // `delivery_plan`; no number, place or price of an order comes back.
    'melarc.ready_pool',
    'melarc.lock_delivery_orders',
    'melarc.create_delivery_run',
    'melarc.lock_delivery_run',
    'melarc.set_delivery_stop_order',
    'melarc.assign_delivery_rider',
    'melarc.rider_day_pickups',
    // SLICE-002, task C4 (migration 0205): readiness, the motorcycle, the release, the rider's plan and its reorder; each judges its caller first.
    'melarc.rider_readiness_failures',
    'melarc.record_rider_readiness',
    'melarc.report_motorcycle',
    'melarc.clear_motorcycle_report',
    'melarc.release_delivery_run',
    'melarc.rider_draft_runs',
    'melarc.rider_draft_stops',
    'melarc.rider_is_assigned_to_run',
    'melarc.lock_my_delivery_run',
    'melarc.reorder_my_delivery_stops',
    // SLICE-002, task C2 (migration 0207): the changes of a draft, under the key that builds runs.
    'melarc.add_delivery_stops',
    'melarc.remove_delivery_stops',
    'melarc.transfer_delivery_stops',
    'melarc.cancel_delivery_run',
    'melarc.reopen_delivery_run',
    // SLICE-002, task B6 (migration 0208): the facts a parcel not reached is judged on, and who is calling; each judges its caller first.
    'melarc.carry_facts',
    'melarc.claim_recipient_call',
    // SLICE-002, task D1 (migration 0210): the blockers of a draft, the approval of its load and its withdrawal; each judges its caller first.
    'melarc.delivery_run_blockers',
    'melarc.approve_delivery_run_load',
    'melarc.withdraw_load_approval',
    // SLICE-002, the repair pass (migration 0211): whether the day of an approval has ended, and the digest of the facts an approval is asked with; each
    // judges its caller first. (`approve_delivery_run_load` is restated with the digest as its sixth argument.)
    'melarc.approval_is_expired',
    'melarc.delivery_run_review',
    // SLICE-002, task D2 (migration 0213): the receipt of an approved load, by the rider or by an officer on its direct word; it judges its caller first.
    'melarc.receive_delivery_run_load',
    'melarc.rider_load_approval',
    'melarc.lock_run_for_receipt',
    // SLICE-002, task D2 part 2 (migration 0214): a rider's report against a load, Ops's resolution of it and the recall of a received load; each judges its caller first.
    'melarc.report_load_discrepancy',
    'melarc.resolve_load_discrepancy',
    'melarc.recall_delivery_run_load',
    'melarc.receipt_recorder_display',
    // SLICE-002, task C5 (migration 0217): whether a day has ended, the next day a destination is served, the one writer of a revised promise and the day-end lane's one operation; each judges its caller first.
    'melarc.day_has_ended',
    'melarc.next_service_day',
    'melarc.append_delivery_commitment',
    'melarc.expire_delivery_drafts',
    // SLICE-002, task B7 (migration 0218): a parcel's contacts, added, read and ended; each judges its caller first (an officer of the hub, or the rider that holds the call).
    'melarc.add_order_contact',
    'melarc.end_order_contact',
    'melarc.list_order_contacts',
    // SLICE-002, task B5 (migration 0219): the verdict on a new date and the routine reschedule it admits (the owner's only), and the promise's read and an officer's revision (each judges its caller first).
    'melarc.reschedule_judgement',
    'melarc.apply_routine_reschedule',
    'melarc.list_delivery_commitments',
    'melarc.revise_delivery_commitment',
    // SLICE-002, the Batch 5 corrections (migrations 0220 to 0222): the rider's answer after its stop was released, a kept contact reconfirmed for the day, and the requests of a different place, read and decided
    // (each judges its caller first).
    'melarc.call_made_by_rider',
    'melarc.call_record_after',
    'melarc.confirm_order_contact',
    'melarc.decide_location_change',
    'melarc.list_location_changes',
    // SLICE-002, tasks B9 and B2 (migration 0226): the holding area's read and follow-up, the officer's escalation and the one extension (each judges its caller first).
    'melarc.list_held_parcels',
    'melarc.record_hold_follow_up',
    'melarc.escalate_recipient_confirmation',
    'melarc.decide_hold_extension',
    // SLICE-002, task B3 (migration 0227): a sender's instructions, their application, the two-party reinstatement and the read of a parcel's exception (each judges its caller first).
    'melarc.record_contact_instruction',
    'melarc.record_vendor_hold_instruction',
    'melarc.apply_contact_instruction',
    'melarc.reinstate_refused_confirmation',
    'melarc.order_contact_exception',
    'melarc.official_number_unreached',
    // SLICE-002, task D3 (migration 0215): the rider's own start of a received run; it judges its caller first.
    'melarc.start_delivery_run',
    // What was written on a parcel, beside what its card says now (R4 section 4.2 Q1 and Q2); judges its caller and the card's own visibility first.
    'melarc.delivery_card_originals',
    // SLICE-002, task B8 (migration 0232): an officer's early send of the delivery-morning SMS and the read of what became of a parcel's morning text (each judges its caller first).
    'melarc.request_morning_notice',
    'melarc.read_morning_notice',
    // SLICE-002, Batch 14, item 05 (migration 0255): whether an officer's early send would be accepted now, judged as the read of the text is.
    'melarc.morning_text_may_go_now',
    // SLICE-002, Batch 14, item 06 (migration 0256): the facts a checker decides a change of terms on, for the change's own order (judged as the names of a change are).
    'melarc.terms_change_decision_facts',
    // SLICE-002, Batch 14's repairs, C2 (migration 0260): the change that waits for the recipient's agreement on a held parcel, told to the staff who read the record (judged as the read of the record is).
    'melarc.agreement_follow_up_of',
    // SLICE-002, the owner's decisions 1 and 7 of 22 December 2026 (migration 0264): an officer's record of the recipient's agreement to a dearer change (judges its caller, the key and the hub first).
    // The lock the record takes before it reads the facts it rests on (migration 0264, the same decisions): the change's and then the order's, in the order the decision takes them, for the officer who may ask for a repricing.
    'melarc.lock_change_for_agreement',
    'melarc.record_terms_agreement',
    // SLICE-002, the independent review of PR #158, finding 1 (migration 0266): the same record for a payer correction (it judges its caller, the key and the hub first), the lock it takes before it reads (the correction's and
    // then the order's, as the decision takes them), and the facts the checker decides a correction on (judged as the names of a correction are). `decide_payer_correction` is the same name with the Vendor's consent as its fourth argument.
    // SLICE-002, the independent review of PR #158, finding 3 (migration 0267): the receiver who answered a call that agreed nothing, named by the officer who made it (judges its caller, the key, the hub and the call first).
    'melarc.record_call_speaker',
    'melarc.lock_correction_for_agreement',
    'melarc.record_correction_agreement',
    'melarc.payer_correction_decision_facts',
    // SLICE-002, task B10 (migration 0233): the calls of the officer's hubs for the queue's views, and their search by a name, a reference or an exact number (each judges its caller first).
    'melarc.recipient_queue_facts',
    'melarc.search_recipient_calls',
    // SLICE-002, Batch 8 A5 (migration 0238): a call's state in effect (a standing refusal is REFUSED), the record read as the caller reads it.
    'melarc.call_state_in_effect',
    // SLICE-002, Batch 12, finding A (migration 0244): whether a held record names nothing for Ops to decide, the record read as the caller reads it (the call and the guard ask it too).
    'melarc.undated_hold',
    // SLICE-002, Batch 12, finding F1 (migration 0245): the revision of a parcel as the pool shows it, asked by the pool's read and by the save of a run (staff under the key that reads or builds runs, for an order of the
    // caller's hubs); only a digest comes back.
    'melarc.order_planning_revision',
    // SLICE-002, Batch 12, finding B (migration 0246): whether the rider that holds the call of an order holds it on a run, a released draft included; one boolean, true only for a rider that holds the call and whose live stop of the order is on that run, assigned to it, and nothing of a run or a stop comes back.
    'melarc.rider_holds_call_on_run',
    // SLICE-002, Batch 13, A2 (migration 0248): the judgement of a held parcel's one extension for a page of the holding area (staff under the key that reads dispatch, for the orders of the caller's hubs); the same
    // judgement the writer asks, so the offer and the grant cannot differ. It decides nothing of the caller's own standing.
    'melarc.hold_extension_offers',
  ],
  // The notification lane's grant set holds the one operation that tells a handshake its code was accepted by the provider (migration 0070, S1.27):
  // it moves a handshake from CODE_GENERATED to CODE_DELIVERED at the generation it was told and writes the event, and answers the notification
  // capability alone. The worker's login holds it only through this role, and the check asks both the role and the login that inherits it,
  // so the line is on both.
  // And the one that gives it the number a fallback code is texted to (migration 0073, F-23): the vendor credential's registered phone, for the request its envelope names
  // and only while a fallback code is live for it. The lane reads neither the organisation nor the credential.
  [WORKER_NOTIFICATION_ROLE]: [
    'melarc.handshake_mark_delivered',
    // The one that tells a handshake the text of its code could not be sent (migration 0199, D-CL14): the one handshake of the request the envelope names, once for a code, with its event.
    'melarc.handshake_mark_code_text_not_sent',
    'melarc.notification_handshake_number',
    // The number a recipient's notice of a changed price is texted to, for the order the envelope names (migration 0131, Run K).
    'melarc.notification_party_notice',
    // The destination of a notice of an escalation (the vendor's business phone or email, or the recipient's number) and the order's code, for the one envelope the lane is working on (migration 0155, SLICE-008, S8.23).
    'melarc.notification_escalation_notice',
    // The sender's business phone, the parcel's reference and whether a contact notice is still worth sending, for the one envelope the lane is working on (migration 0227, SLICE-002 B3).
    'melarc.notification_contact_notice',
    // The number, the reference, the amount and why a recipient's text before delivery may not go, for the one envelope the lane is working on (migration 0232, SLICE-002 B8).
    'melarc.notification_recipient_notice',
  ],
  // The failure backstop lane's grant set holds the one operation that escalates the failures left undecided beyond their hub's threshold (migration 0084, S1.28; D-A1): it
  // answers the pickup_backstop capability alone, reads the failed stops and the hub's threshold, sets the moment of the escalation and writes its event, in one change. The
  // worker's login holds it only through this role, and the check asks both the role and the login that inherits it, so the line is on both.
  [WORKER_PICKUP_BACKSTOP_ROLE]: ['melarc.failure_backstop_escalate'],
  // The day-end lane's grant set holds the one operation that expires the drafts whose operating day has ended and moves their ordinary parcels to the next eligible day (migration 0217, SLICE-002 task C5):
  // it answers the delivery_day_end capability alone and does that in one change. The worker's login holds it only through this role, and the check asks both.
  [WORKER_DELIVERY_DAY_END_ROLE]: [
    'melarc.expire_delivery_drafts',
    'melarc.hold_clock_run',
    // The day-end lane's third act: the recipient's texts before delivery, decided with their envelopes (migration 0232, SLICE-002 B8).
    'melarc.send_recipient_notices',
  ],
  // The session standing check's grant set holds the one read that counts the sessions no act has ended of a person who is not active, and the staff sessions issued from a bundle the person no longer holds
  // (migration 0181, D-09-23): it answers the session_standing_check capability alone, reads nothing but those, writes nothing, and answers four counts. The worker's login holds it only through this role, and
  // the check asks both the role and the login that inherits it, so the line is on both.
  [WORKER_SESSION_STANDING_CHECK_ROLE]: ['melarc.sessions_outliving_access'],
  // The delivery state gauges' grant set holds the one read that counts four states (the parcels held, the loads approved and never received, the reports left open, the parcels held as not recovered) and dates the
  // oldest of each (migration 0265, SLICE-002, the owner's decision 6 of 22 December 2026): it answers the delivery_state_gauges capability alone, reads as the planning capability reads, writes nothing, and answers
  // counts and ages and nothing of a case. The worker's login holds it only through this role, and the check asks both the role and the login that inherits it, so the line is on both.
  [WORKER_DELIVERY_STATE_GAUGES_ROLE]: ['melarc.delivery_cases_outstanding'],
  [WORKER_RUNTIME_ROLE]: [
    'melarc.handshake_mark_delivered',
    'melarc.handshake_mark_code_text_not_sent',
    'melarc.notification_handshake_number',
    'melarc.notification_party_notice',
    'melarc.notification_escalation_notice',
    'melarc.notification_contact_notice',
    'melarc.notification_recipient_notice',
    'melarc.failure_backstop_escalate',
    'melarc.expire_delivery_drafts',
    // The holding area's clock, the day-end lane's second act (migration 0226, SLICE-002 B9).
    'melarc.hold_clock_run',
    'melarc.send_recipient_notices',
    'melarc.sessions_outliving_access',
    'melarc.delivery_cases_outstanding',
  ],
};

/** Schemas that are the server's own and not ours to inspect. */
const OUR_SCHEMA = `n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'`;

/**
 * `$1` is the role's name, or null for the connected login; `$2` is `APPROVED_DEFINER_EXECUTE` as JSON. Owning includes
 * owning through membership: a role that is a member of the owner has the owner's powers (it can alter or drop a table's
 * policies), so `pg_has_role(.., 'MEMBER')` is used, which is true for the role itself and for any role it belongs to,
 * directly or indirectly.
 */
export const ROLE_POSTURE_SQL = `
  SELECT r.rolname AS role,
         r.rolsuper, r.rolbypassrls, r.rolcreatedb, r.rolcreaterole, r.rolreplication,
         EXISTS (SELECT 1 FROM pg_roles p
                  WHERE p.rolname LIKE 'pg\\_%' AND p.rolname <> 'pg_database_owner'
                    AND pg_has_role(r.oid, p.oid, 'MEMBER')) AS has_predefined_role,
         EXISTS (SELECT 1 FROM pg_roles m
                  WHERE m.oid <> r.oid AND m.rolname NOT LIKE 'pg\\_%'
                    AND pg_has_role(r.oid, m.oid, 'MEMBER')
                    AND (m.rolsuper OR m.rolbypassrls OR m.rolcreatedb OR m.rolcreaterole
                         OR m.rolreplication OR m.rolcanlogin)) AS member_of_unsafe_role,
         EXISTS (SELECT 1 FROM pg_db_role_setting s, unnest(s.setconfig) AS setting
                  WHERE s.setrole IN (r.oid, 0)
                    AND s.setdatabase IN (0, (SELECT oid FROM pg_database WHERE datname = current_database()))
                    AND setting LIKE 'melarc.%') AS has_stored_context,
         EXISTS (SELECT 1 FROM pg_database d
                  WHERE d.datname = current_database()
                    AND pg_has_role(r.oid, d.datdba, 'MEMBER')) AS owns_database,
         EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                  WHERE pg_has_role(r.oid, c.relowner, 'MEMBER') AND ${OUR_SCHEMA}) AS owns_objects,
         EXISTS (SELECT 1 FROM pg_namespace n
                  WHERE pg_has_role(r.oid, n.nspowner, 'MEMBER') AND ${OUR_SCHEMA}) AS owns_schema,
         EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                  WHERE pg_has_role(r.oid, p.proowner, 'MEMBER') AND ${OUR_SCHEMA}) AS owns_function,
         EXISTS (SELECT 1 FROM pg_roles x
                  WHERE pg_has_role(r.oid, x.oid, 'MEMBER')
                    AND has_database_privilege(x.oid, current_database(), 'CREATE')) AS can_create_in_database,
         EXISTS (SELECT 1 FROM pg_roles x CROSS JOIN pg_namespace n
                  WHERE pg_has_role(r.oid, x.oid, 'MEMBER') AND ${OUR_SCHEMA}
                    AND has_schema_privilege(x.oid, n.oid, 'CREATE')) AS can_create_in_schema,
         EXISTS (SELECT 1 FROM pg_roles x CROSS JOIN pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                  WHERE pg_has_role(r.oid, x.oid, 'MEMBER') AND p.prosecdef AND ${OUR_SCHEMA}
                    AND has_function_privilege(x.oid, p.oid, 'EXECUTE')
                    AND (n.nspname || '.' || p.proname) NOT IN
                        (SELECT jsonb_array_elements_text(coalesce($2::jsonb -> x.rolname, '[]'::jsonb)))) AS can_execute_definer
    FROM pg_roles r
   WHERE r.rolname = coalesce($1::text, current_user)`;

/** The values of the two parameters of {@link ROLE_POSTURE_SQL} for a role, or for the connected login when it is null. */
export const rolePostureParameters = (role: string | null): [string | null, string] => [
  role,
  JSON.stringify(APPROVED_DEFINER_EXECUTE),
];

/** The flags that make the role unsafe, in the order of {@link POSTURE_FLAGS}. */
export function unsafeFlags(posture: Readonly<Record<string, unknown>>): PostureFlag[] {
  return POSTURE_FLAGS.filter((flag) => posture[flag] !== false);
}
