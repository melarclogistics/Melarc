-- SLICE-001, Stage 5, item 5 (D-CL5, OB-S1-22; the Product Owner's decision of 5 December 2026): THE RETURN OF A REQUEST TO THE POOL. A stop that Ops skipped because the run was cut short
-- (the reason RUN_CUT_SHORT) keeps its claim on its request, as every skip does (the ruling of 1 November 2026), so the request cannot go on another run. Ops now releases that claim by an
-- explicit act, once and never undone, with a note and an audit event: the request returns to the pool as it was (still CONFIRMED, the same promise and attempt number), its rider commitment ends
-- as when a manifest is cancelled (the mark rider_assigned is lowered with the claim that gave it), and it goes on the next run as a carry-over. No table or column changes and no new key: the
-- act is under the key of the skip, pickup.stop.skip. Applied as melarc_migration_elevated, a member of melarc_owner (MIGRATION_AND_SEEDING.md section 5.1).
--
--   1. THE GUARD OF A STOP, restated from its last definition (0099): under the key of the skip, a stop that is already SKIPPED may have the moment of its release set, once, if the reason of its skip is
--      RUN_CUT_SHORT, and nothing else of it changes; the moment is the database's. Any other write under the key of a stop that is not still to be worked is refused as before.
--   2. THE GUARD OF A REQUEST, restated from its last definition (0084): under the key of the skip, the mark of a rider is lowered on a confirmed request, and only after the claim of a stop skipped because
--      the run was cut short has been released and no stop holds the request any more; and, for every statement under that key, nothing else of the request changes.
--   3. THE POLICY. The key of the skip may update a confirmed request of the hubs of its grant: the guard above says what the update may be.

CREATE OR REPLACE FUNCTION melarc.pickup_stop_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  catalogue public.reason_code%ROWTYPE;
  instant timestamp with time zone;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.pickup_manifest_id IS DISTINCT FROM OLD.pickup_manifest_id
     OR NEW.pickup_request_id IS DISTINCT FROM OLD.pickup_request_id
     OR NEW.responsible_hub_id IS DISTINCT FROM OLD.responsible_hub_id
     OR NEW.carryover_snapshot IS DISTINCT FROM OLD.carryover_snapshot
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'a pickup stop keeps its manifest, its request, its hub and its carry-over reason' USING ERRCODE = '23514';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state
     AND NOT (
       (OLD.state = 'PENDING' AND NEW.state IN ('ARRIVED', 'SKIPPED'))
       OR (OLD.state = 'ARRIVED' AND NEW.state IN ('COLLECTED', 'PARTIALLY_COLLECTED', 'FAILED', 'SKIPPED'))
     ) THEN
    RAISE EXCEPTION 'a pickup stop moves from PENDING to ARRIVED or SKIPPED and from ARRIVED to COLLECTED, PARTIALLY_COLLECTED, FAILED or SKIPPED, and no other way' USING ERRCODE = '23514';
  END IF;
  IF OLD.released_at IS NOT NULL AND NEW.released_at IS DISTINCT FROM OLD.released_at THEN
    RAISE EXCEPTION 'the release of the claim of a pickup stop is never changed or cleared' USING ERRCODE = '23514';
  END IF;
  IF OLD.state IN ('COLLECTED', 'PARTIALLY_COLLECTED', 'FAILED', 'SKIPPED')
     AND (to_jsonb(NEW) - 'released_at' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'released_at' - 'version') THEN
    RAISE EXCEPTION 'a resolved pickup stop is frozen but for the release of its claim' USING ERRCODE = '23514';
  END IF;
  IF NEW.pickup_summary IS DISTINCT FROM OLD.pickup_summary THEN
    IF OLD.pickup_summary IS NOT NULL THEN
      RAISE EXCEPTION 'the summary of a pickup stop is made once and never changed' USING ERRCODE = '23514';
    END IF;
    IF coalesce(current_setting('melarc.authorization_key', true), '') <> 'pickup.manifest.dispatch' THEN
      RAISE EXCEPTION 'only the dispatch of a manifest makes the summary of its stops' USING ERRCODE = '23514';
    END IF;
  END IF;
  -- The moment of an arrival is the rider's act and no other writer's. A grant is not per key, and the planning reaches a stop through a policy that
  -- lets it order the stops and cancel the manifest by skipping them together with the release of their claims, a skip whose statement may carry
  -- other columns with it (below). It has no reason to write an arrival, so a change of the moment under it is refused, whatever else the same
  -- statement writes. (The keys of the cancellation of a request and of the skip are held to their own columns by their rules below, which include this one.)
  IF NEW.arrived_at IS DISTINCT FROM OLD.arrived_at
     AND coalesce(current_setting('melarc.authorization_key', true), '') = 'pickup.manifest.create' THEN
    RAISE EXCEPTION 'the moment of an arrival is written by the arrival of the rider and by no ordering' USING ERRCODE = '23514';
  END IF;
  IF coalesce(current_setting('melarc.authorization_key', true), '') = 'pickup.manifest.create' THEN
    IF NEW.sequence IS DISTINCT FROM OLD.sequence THEN
      IF (to_jsonb(NEW) - 'sequence' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'sequence' - 'version') THEN
        RAISE EXCEPTION 'the ordering of the stops changes their sequence and nothing else' USING ERRCODE = '23514';
      END IF;
    ELSIF (to_jsonb(NEW) - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'version')
          AND NOT (NEW.state = 'SKIPPED' AND NEW.released_at IS NOT NULL) THEN
      RAISE EXCEPTION 'the cancellation of a manifest skips a stop and releases its claim together' USING ERRCODE = '23514';
    END IF;
  ELSIF coalesce(current_setting('melarc.authorization_key', true), '') = 'pickup.manifest.dispatch'
        AND (to_jsonb(NEW) - 'pickup_summary' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'pickup_summary' - 'version') THEN
    RAISE EXCEPTION 'the dispatch of a manifest makes the summary of a stop and changes nothing else of it' USING ERRCODE = '23514';
  ELSIF coalesce(current_setting('melarc.authorization_key', true), '') = 'pickup.request.cancel' THEN
    -- The cancellation of a request skips the stop that holds it, if it is still to be worked, and writes nothing else: the stop keeps its place in the
    -- order, its claim (the cancelled request must not return to the pool that can be manifested) and the arrival the rider recorded (the evidence
    -- of a visit that happened). The reason is the system's, not one of the catalogue Ops chooses from when it skips a stop for itself. Only a stop
    -- that is still to be worked can be skipped: the moves above allow SKIPPED from PENDING and ARRIVED alone, and a resolved stop is frozen.
    IF NEW.state <> 'SKIPPED' THEN
      RAISE EXCEPTION 'the cancellation of a request skips a stop and does nothing else' USING ERRCODE = '23514';
    END IF;
    IF (to_jsonb(NEW) - 'state' - 'resolved_at' - 'skip_snapshot' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'state' - 'resolved_at' - 'skip_snapshot' - 'version') THEN
      RAISE EXCEPTION 'the skip a cancellation makes writes the state, the moment and the reason, and keeps the place, the claim and the arrival of the stop' USING ERRCODE = '23514';
    END IF;
    IF NEW.resolved_at IS NULL OR (NEW.skip_snapshot ->> 'reason_code') IS DISTINCT FROM 'REQUEST_CANCELLED' THEN
      RAISE EXCEPTION 'the skip a cancellation makes carries its moment and the reason REQUEST_CANCELLED' USING ERRCODE = '23514';
    END IF;
  ELSIF coalesce(current_setting('melarc.authorization_key', true), '') = 'pickup.stop.skip' THEN
    -- THE RETURN TO THE POOL (SLICE-001, Stage 5, D-CL5; the Product Owner's decision of 5 December 2026): Ops releases the claim of a stop that was skipped because the run was cut short, once,
    -- and nothing else of the stop changes. The skip itself never released the claim (the ruling of 1 November 2026): this is the explicit release, under the key of the skip. The moment is
    -- the database's, whatever the writer gave.
    IF OLD.state = 'SKIPPED' THEN
      IF OLD.released_at IS NOT NULL OR NEW.released_at IS NULL THEN
        RAISE EXCEPTION 'the claim of a skipped stop is released once' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_released';
      END IF;
      IF (OLD.skip_snapshot ->> 'reason_code') IS DISTINCT FROM 'RUN_CUT_SHORT' THEN
        RAISE EXCEPTION 'Ops returns a request to the pool only from a stop that was skipped because the run was cut short' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_run_cut_short';
      END IF;
      IF (to_jsonb(NEW) - 'released_at' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'released_at' - 'version') THEN
        RAISE EXCEPTION 'the release of a claim writes the moment of the release and nothing else of the stop' USING ERRCODE = '23514';
      END IF;
      NEW.released_at := pg_catalog.clock_timestamp();
      RETURN NEW;
    END IF;
    -- Ops's authorised skip (MSC-DEC-412): a stop still to be worked becomes SKIPPED, with its moment and the snapshot of the reason, and nothing
    -- else of it changes, so it keeps its place in the order, its arrival and its claim (a skip does not release it). The reason is a code of the
    -- PICKUP_STOP_SKIP catalogue, active, with a note where the code requires one: the system's own codes (the cancellation of a request or of a
    -- manifest) are not in the catalogue, so the key cannot write them. The moment in the snapshot is the moment of the skip.
    IF NEW.state <> 'SKIPPED' THEN
      RAISE EXCEPTION 'the skip of a stop moves it to SKIPPED and does nothing else' USING ERRCODE = '23514';
    END IF;
    IF (to_jsonb(NEW) - 'state' - 'resolved_at' - 'skip_snapshot' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'state' - 'resolved_at' - 'skip_snapshot' - 'version') THEN
      RAISE EXCEPTION 'the skip of a stop writes the state, the moment and the reason, and keeps the place, the claim and the arrival of the stop' USING ERRCODE = '23514';
    END IF;
    IF NEW.resolved_at IS NULL
       OR (NEW.skip_snapshot ->> 'skipped_at') IS NULL
       OR (NEW.skip_snapshot ->> 'skipped_at')::timestamptz IS DISTINCT FROM NEW.resolved_at THEN
      RAISE EXCEPTION 'the skip of a stop carries its moment, and the snapshot names the same moment' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.reason_code rc
       WHERE rc.domain = 'PICKUP_STOP_SKIP' AND rc.active AND rc.code = (NEW.skip_snapshot ->> 'reason_code')
         AND (NOT rc.requires_note OR btrim(coalesce(NEW.skip_snapshot ->> 'note', '')) <> '')
    ) THEN
      RAISE EXCEPTION 'the skip of a stop gives an active reason of the PICKUP_STOP_SKIP catalogue, with its note where the reason requires one' USING ERRCODE = '23514';
    END IF;
  ELSIF coalesce(current_setting('melarc.authorization_key', true), '') = 'pickup.run.execute' THEN
    IF OLD.state <> 'PENDING' OR NEW.state <> 'ARRIVED' THEN
      RAISE EXCEPTION 'the arrival at a stop moves a pending stop to ARRIVED and does nothing else' USING ERRCODE = '23514';
    END IF;
    IF NEW.arrived_at IS NULL
       OR (to_jsonb(NEW) - 'state' - 'arrived_at' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'state' - 'arrived_at' - 'version') THEN
      RAISE EXCEPTION 'the arrival at a stop changes its state and the moment of the arrival and nothing else' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.pickup_manifest m
       WHERE m.id = NEW.pickup_manifest_id AND m.state = 'IN_PROGRESS' AND m.assigned_rider_id = melarc.current_rider_id()
    ) THEN
      RAISE EXCEPTION 'a stop is arrived at once its run has started, by the rider the run is assigned to' USING ERRCODE = '23514';
    END IF;
    -- The moment of the arrival is the database's own, taken now that the stop's lock is held, as the moment of a failure is: a writer under this key does not choose it. It is the
    -- moment the door wait is measured from (a vendor-unavailable failure is accepted once the wait has passed since it), so a moment given by the writer would be a wait given by the writer.
    NEW.arrived_at := pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp());
  ELSIF current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') IN ('pickup.collection.confirm', 'pickup.handshake.override', 'pickup.handshake.resolve') THEN
    -- The close of a counted stop by its handshake (S1.27, migration 0070): an operation of the handshake, running as the owner under the rider's, the vendor's or the
    -- officer's own key, moves a stop that has been arrived at to COLLECTED or PARTIALLY_COLLECTED, with its moment, and writes nothing else of it. The record's
    -- variance names the state (equal counts and more than were booked close it collected, fewer partially collected) and the handshake must already have ended well, so a stop is never closed
    -- by anything that has not verified, been overridden or been resolved by hand. Under the same keys a statement may take the lock of a stop and change nothing.
    IF NEW.state IS DISTINCT FROM OLD.state THEN
      IF OLD.state <> 'ARRIVED' OR NEW.state NOT IN ('COLLECTED', 'PARTIALLY_COLLECTED') OR NEW.resolved_at IS NULL THEN
        RAISE EXCEPTION 'the handshake closes a stop that has been arrived at, as collected or partially collected, with its moment' USING ERRCODE = '23514';
      END IF;
      IF (to_jsonb(NEW) - 'state' - 'resolved_at' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'state' - 'resolved_at' - 'version') THEN
        RAISE EXCEPTION 'the close of a stop by its handshake writes the state and the moment and nothing else' USING ERRCODE = '23514';
      END IF;
      -- (The relations are named with their schema: the operations that fire this guard run with an empty search path.)
      IF NOT EXISTS (
           SELECT 1 FROM public.collection_record c
            WHERE c.pickup_stop_id = NEW.id AND ((c.variance IN ('MATCH', 'OVER') AND NEW.state = 'COLLECTED') OR (c.variance = 'SHORT' AND NEW.state = 'PARTIALLY_COLLECTED')))
         OR NOT EXISTS (SELECT 1 FROM public.collection_handshake h WHERE h.pickup_stop_id = NEW.id AND h.state IN ('VERIFIED', 'MANUALLY_RESOLVED')) THEN
        RAISE EXCEPTION 'a stop is closed as its count says, by a handshake that has ended well' USING ERRCODE = '23514';
      END IF;
    ELSIF (to_jsonb(NEW) - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'version') THEN
      RAISE EXCEPTION 'under the key of a handshake a stop is locked or closed, and nothing else of it is written' USING ERRCODE = '23514';
    END IF;
  ELSIF coalesce(current_setting('melarc.authorization_key', true), '') = 'pickup.failure.report' THEN
    -- The report of a failure (S1.28, migration 0072): the rider's key moves a stop that has been arrived at to FAILED, with the fixed category, the snapshot of the
    -- reason and the moment, and writes nothing else of it, so the stop keeps its place in the order, its arrival and its claim (a failure does not release it).
    -- What is the catalogue's or the clock's is judged here, for every writer: the reason is an active reason of the PICKUP_FAILURE catalogue with the label and the
    -- attribution the catalogue holds now, in the shape the application builds, and it satisfies its metadata (a note where it asks for one, a contact attempt
    -- where it asks for one, and a photo, meaning evidence attached to the stop in pickup_stop_evidence, where it asks for one) and belongs to the category the failure is reported under
    -- (D-A4: the catalogue binds each reason to one category, so the door wait and the escalation-only rule cannot be stepped around by pairing). The moment is the
    -- database's own, taken now that the stop's lock is held, and the snapshot names the same moment; a moment given by the writer is not kept.
    IF OLD.state <> 'ARRIVED' OR NEW.state <> 'FAILED' THEN
      RAISE EXCEPTION 'the report of a failure moves a stop that has been arrived at to FAILED and does nothing else' USING ERRCODE = '23514';
    END IF;
    IF (to_jsonb(NEW) - 'state' - 'resolved_at' - 'failure_category' - 'failure_reason_snapshot' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'state' - 'resolved_at' - 'failure_category' - 'failure_reason_snapshot' - 'version') THEN
      RAISE EXCEPTION 'the report of a failure writes the state, the moment, the category and the reason, and keeps the place, the claim and the arrival of the stop' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.pickup_manifest m
       WHERE m.id = NEW.pickup_manifest_id AND m.state = 'IN_PROGRESS' AND m.assigned_rider_id = melarc.current_rider_id()
    ) THEN
      RAISE EXCEPTION 'a failure is reported once the run has started, by the rider the run is assigned to' USING ERRCODE = '23514';
    END IF;
    IF NEW.failure_reason_snapshot IS NULL THEN
      RAISE EXCEPTION 'a failure gives the reason of the catalogue' USING ERRCODE = '23514', DETAIL = 'reason=REASON_REQUIRED';
    END IF;
    IF jsonb_typeof(NEW.failure_reason_snapshot) IS DISTINCT FROM 'object'
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(NEW.failure_reason_snapshot) AS k(key) WHERE k.key NOT IN ('reason_code', 'label', 'attribution', 'note', 'contact_attempts'))
       OR jsonb_typeof(NEW.failure_reason_snapshot -> 'label') IS DISTINCT FROM 'string'
       OR ((NEW.failure_reason_snapshot -> 'note') IS NOT NULL
           AND (jsonb_typeof(NEW.failure_reason_snapshot -> 'note') <> 'string' OR char_length(NEW.failure_reason_snapshot ->> 'note') > 1000)) THEN
      RAISE EXCEPTION 'the reason of a failure is kept as the application builds it' USING ERRCODE = '23514', DETAIL = 'reason=REASON_NOT_ACTIVE';
    END IF;
    -- The contact attempts, where there are any: at most ten, each the moment as the application writes it (an instant in UTC, to the millisecond) and what came of it.
    IF (NEW.failure_reason_snapshot -> 'contact_attempts') IS NOT NULL
       AND (jsonb_typeof(NEW.failure_reason_snapshot -> 'contact_attempts') <> 'array'
            OR jsonb_array_length(NEW.failure_reason_snapshot -> 'contact_attempts') > 10
            OR EXISTS (
              SELECT 1 FROM jsonb_array_elements(NEW.failure_reason_snapshot -> 'contact_attempts') AS e(attempt)
               WHERE jsonb_typeof(e.attempt) IS DISTINCT FROM 'object'
                  OR NOT jsonb_exists_all(e.attempt, ARRAY['method', 'attempted_at', 'outcome'])
                  OR (e.attempt - ARRAY['method', 'attempted_at', 'outcome', 'note']) <> '{}'::jsonb
                  OR jsonb_typeof(e.attempt -> 'attempted_at') IS DISTINCT FROM 'string'
                  OR jsonb_typeof(e.attempt -> 'outcome') IS DISTINCT FROM 'string'
                  OR (e.attempt ->> 'attempted_at') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$'
                  OR (e.attempt ->> 'outcome') ~ '^[[:space:]]*$'
                  OR char_length(e.attempt ->> 'outcome') > 1000
                  OR jsonb_typeof(e.attempt -> 'method') IS DISTINCT FROM 'string'
                  OR (e.attempt ->> 'method') NOT IN ('PHONE_CALL', 'SMS', 'IN_PERSON')
                  OR (pg_catalog.jsonb_exists(e.attempt, 'note')
                      AND (jsonb_typeof(e.attempt -> 'note') IS DISTINCT FROM 'string' OR (e.attempt ->> 'note') ~ '^[[:space:]]*$' OR char_length(e.attempt ->> 'note') > 1000)))) THEN
      RAISE EXCEPTION 'the contact attempts of a failure are kept as the application builds them' USING ERRCODE = '23514', DETAIL = 'reason=REASON_NOT_ACTIVE';
    END IF;
    SELECT * INTO catalogue FROM public.reason_code AS rc
     WHERE rc.code = (NEW.failure_reason_snapshot ->> 'reason_code') AND rc.domain = 'PICKUP_FAILURE';
    IF NOT FOUND OR NOT catalogue.active
       OR catalogue.label IS DISTINCT FROM (NEW.failure_reason_snapshot ->> 'label')
       OR catalogue.attribution IS DISTINCT FROM (NEW.failure_reason_snapshot ->> 'attribution') THEN
      RAISE EXCEPTION 'the reason of a failure is an active reason of the PICKUP_FAILURE catalogue, as the catalogue holds it' USING ERRCODE = '23514', DETAIL = 'reason=REASON_NOT_ACTIVE';
    END IF;
    IF catalogue.failure_category IS DISTINCT FROM NEW.failure_category THEN
      RAISE EXCEPTION 'the reason of a failure belongs to the category the catalogue gives it' USING ERRCODE = '23514', DETAIL = 'reason=REASON_CATEGORY_MISMATCH';
    END IF;
    IF catalogue.requires_note AND coalesce(NEW.failure_reason_snapshot ->> 'note', '') ~ '^[[:space:]]*$' THEN
      RAISE EXCEPTION 'the reason of this failure asks for a note' USING ERRCODE = '23514', DETAIL = 'reason=REASON_REQUIRED';
    END IF;
    IF catalogue.requires_contact_attempt AND coalesce(jsonb_array_length(NEW.failure_reason_snapshot -> 'contact_attempts'), 0) = 0 THEN
      RAISE EXCEPTION 'the reason of this failure asks for a contact attempt' USING ERRCODE = '23514', DETAIL = 'reason=REASON_REQUIRED';
    END IF;
    IF catalogue.requires_photo AND NOT EXISTS (SELECT 1 FROM public.pickup_stop_evidence AS photo WHERE photo.pickup_stop_id = NEW.id) THEN
      RAISE EXCEPTION 'the reason of this failure asks for a photo' USING ERRCODE = '23514', DETAIL = 'reason=REASON_REQUIRED';
    END IF;
    instant := date_trunc('milliseconds', clock_timestamp());
    -- The door wait (review of 5 November 2026; pickup-collection.md, "Vendor simply busy"): the category VENDOR_UNAVAILABLE is accepted once the hub's door wait has passed since
    -- the rider arrived, on the database's clock and the arrival the database recorded. The other categories carry no wait.
    IF NEW.failure_category = 'VENDOR_UNAVAILABLE'
       AND (OLD.arrived_at IS NULL OR instant < OLD.arrived_at + pg_catalog.make_interval(mins => melarc.rider_door_wait_minutes(NEW.responsible_hub_id))) THEN
      RAISE EXCEPTION 'the rider has not waited at the door as long as the hub requires' USING ERRCODE = '23514', DETAIL = 'reason=PICKUP_DOOR_WAIT_NOT_ELAPSED';
    END IF;
    NEW.resolved_at := instant;
    NEW.failure_reason_snapshot := NEW.failure_reason_snapshot || jsonb_build_object('reported_at', to_char(instant AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION melarc.pickup_request_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  acting_key text := coalesce(current_setting('melarc.authorization_key', true), '');
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.code IS DISTINCT FROM OLD.code
     OR NEW.vendor_organization_id IS DISTINCT FROM OLD.vendor_organization_id
     OR NEW.ad_hoc_sender_id IS DISTINCT FROM OLD.ad_hoc_sender_id
     OR NEW.responsible_hub_id IS DISTINCT FROM OLD.responsible_hub_id
     OR NEW.pickup_intent IS DISTINCT FROM OLD.pickup_intent
     OR NEW.declared_package_count IS DISTINCT FROM OLD.declared_package_count
     OR NEW.replaces_request_id IS DISTINCT FROM OLD.replaces_request_id
     OR NEW.attempt_number IS DISTINCT FROM OLD.attempt_number
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'a pickup request keeps its identity, its sender, its hub, its intent, its package count and its place in the chain' USING ERRCODE = '23514';
  END IF;
  IF OLD.escalated_at IS NOT NULL AND NEW.escalated_at IS DISTINCT FROM OLD.escalated_at THEN
    RAISE EXCEPTION 'an escalation is recorded once and is never taken back or moved' USING ERRCODE = '23514';
  END IF;
  -- S1.28 (0084; OB-S1-66): an escalation is a resolution of a FAILED request. The moment is recorded only for a confirmed request that has a stop that failed, whoever writes it: the officer
  -- of the Ops decision queue and the backstop alike. The stops are read as the invoker, through row-level security: the officer of the request's hub reads them under the key of the
  -- escalation, and the backstop reads the failed ones under its capability.
  IF OLD.escalated_at IS NULL AND NEW.escalated_at IS NOT NULL THEN
    IF OLD.state <> 'CONFIRMED' OR NEW.state <> 'CONFIRMED' THEN
      RAISE EXCEPTION 'only a confirmed request is escalated' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.pickup_stop AS failed WHERE failed.pickup_request_id = NEW.id AND failed.state = 'FAILED') THEN
      RAISE EXCEPTION 'only a request whose stop failed is escalated' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT';
    END IF;
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state
     AND NOT (
       (OLD.state = 'PENDING' AND NEW.state IN ('CONFIRMED', 'CANCELLED'))
       OR (OLD.state = 'CONFIRMED' AND NEW.state = 'CANCELLED')
     ) THEN
    RAISE EXCEPTION 'a pickup request moves from PENDING to CONFIRMED or CANCELLED and from CONFIRMED to CANCELLED, and no other way' USING ERRCODE = '23514';
  END IF;
  IF OLD.state = 'CANCELLED' THEN
    IF NOT (
      OLD.cancellation_charge_outcome = 'APPLIED'
      AND NEW.cancellation_charge_outcome = 'WAIVED'
      AND NEW.cancellation_charge_waived_by IS NOT NULL
      AND (to_jsonb(NEW) - 'cancellation_charge_outcome' - 'cancellation_charge_waived_by' - 'cancellation_charge_waiver_note' - 'version')
          = (to_jsonb(OLD) - 'cancellation_charge_outcome' - 'cancellation_charge_waived_by' - 'cancellation_charge_waiver_note' - 'version')
    ) THEN
      RAISE EXCEPTION 'a cancelled pickup request is frozen but for the waiver of its applied charge' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.rider_assigned IS DISTINCT FROM OLD.rider_assigned THEN
    IF acting_key = 'pickup.manifest.assign' THEN
      IF NOT (NEW.rider_assigned AND NOT OLD.rider_assigned) THEN
        RAISE EXCEPTION 'the assignment of a rider marks a request as having one and never takes the mark back' USING ERRCODE = '23514';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM public.pickup_stop AS held
          JOIN public.pickup_manifest AS run ON run.id = held.pickup_manifest_id
         WHERE held.pickup_request_id = NEW.id AND held.released_at IS NULL AND run.assigned_rider_id IS NOT NULL
      ) THEN
        RAISE EXCEPTION 'a request is marked as having a rider only while a stop that has not released its claim holds it on a manifest that has one' USING ERRCODE = '23514';
      END IF;
    ELSIF acting_key = 'pickup.manifest.create' THEN
      IF NOT (OLD.rider_assigned AND NOT NEW.rider_assigned) THEN
        RAISE EXCEPTION 'the cancellation of a manifest takes the mark of a rider from a request and never gives it' USING ERRCODE = '23514';
      END IF;
      IF EXISTS (
        SELECT 1 FROM public.pickup_stop AS held WHERE held.pickup_request_id = NEW.id AND held.released_at IS NULL
      ) OR NOT EXISTS (
        SELECT 1 FROM public.pickup_stop AS released WHERE released.pickup_request_id = NEW.id AND released.released_at IS NOT NULL
      ) THEN
        RAISE EXCEPTION 'the mark of a rider is taken from a request only when its claim has been released and no stop holds it any more' USING ERRCODE = '23514';
      END IF;
    ELSIF acting_key = 'pickup.stop.skip' THEN
      -- The return of a request to the pool (D-CL5): the mark goes with the claim that gave it, as when a manifest is cancelled, and only after the release of the claim of a stop skipped because the
      -- run was cut short, with no stop holding the request any more.
      IF NOT (OLD.rider_assigned AND NOT NEW.rider_assigned) THEN
        RAISE EXCEPTION 'the return of a request to the pool takes the mark of a rider from it and never gives it' USING ERRCODE = '23514';
      END IF;
      IF OLD.state <> 'CONFIRMED' OR NEW.state <> 'CONFIRMED' THEN
        RAISE EXCEPTION 'only a confirmed request is returned to the pool' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=request_not_confirmed';
      END IF;
      IF EXISTS (
        SELECT 1 FROM public.pickup_stop AS held WHERE held.pickup_request_id = NEW.id AND held.released_at IS NULL
      ) OR NOT EXISTS (
        SELECT 1 FROM public.pickup_stop AS released
         WHERE released.pickup_request_id = NEW.id AND released.released_at IS NOT NULL AND (released.skip_snapshot ->> 'reason_code') = 'RUN_CUT_SHORT'
      ) THEN
        RAISE EXCEPTION 'the mark of a rider is taken from a request returned to the pool only when the claim of its stop skipped because the run was cut short has been released and no stop holds it any more' USING ERRCODE = '23514';
      END IF;
    ELSIF acting_key <> '' THEN
      RAISE EXCEPTION 'only the assignment of a rider and the cancellation of a manifest change the mark of a rider on a request' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF acting_key IN ('pickup.manifest.assign', 'pickup.manifest.create')
     AND (to_jsonb(NEW) - 'rider_assigned' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'rider_assigned' - 'version') THEN
    RAISE EXCEPTION 'a planning act marks or unmarks a request as having a rider and changes nothing else' USING ERRCODE = '23514';
  END IF;
  -- The return of a request to the pool unmarks it and changes nothing else of it, for every statement under the key of the skip (D-CL5).
  IF acting_key = 'pickup.stop.skip'
     AND (to_jsonb(NEW) - 'rider_assigned' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'rider_assigned' - 'version') THEN
    RAISE EXCEPTION 'the return of a request to the pool unmarks it as having a rider and changes nothing else' USING ERRCODE = '23514';
  END IF;
  -- The backstop (0084) sets the moment of an escalation and nothing else of a request, for every statement it can make.
  IF melarc.principal_type() = 'SYSTEM' AND melarc.task_capability() = 'pickup_backstop'
     AND (to_jsonb(NEW) - 'escalated_at' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'escalated_at' - 'version') THEN
    RAISE EXCEPTION 'the backstop sets the moment of an escalation and changes nothing else of a request' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE POLICY "pickup_request_return_to_pool" ON "pickup_request" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'pickup.stop.skip' AND "pickup_request"."state" = 'CONFIRMED'
      AND (melarc.hub_scope_mode() = 'ALL' OR "pickup_request"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'pickup.stop.skip' AND "pickup_request"."state" = 'CONFIRMED'
      AND (melarc.hub_scope_mode() = 'ALL' OR "pickup_request"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
