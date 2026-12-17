-- SLICE-002, task D3 (the owner's Batch 4 instruction of 15 December 2026; openapi.yaml `startDeliveryRun`; R3 section 3.2, R4 section 4.2.1; decisions D-02-14, D-02-16, D-02-33;
-- AC-SLICE-002-16, -19): the rider's own start of a received run. **Only the assigned rider starts it**, on a run that was received (the current receipt, recorded by the
-- rider or on its word), with no recall and no dispute of the receipt open, on its service date, the rider ready (its device and its bike judged again); **in one transaction**
-- the run is `IN_PROGRESS` with its start time, and **only the parcels of the current receipt that were not recovered, restored or already gone** go from `ASSIGNED` to
-- `OUT_FOR_DELIVERY`. No stop moves (the first stop's arrival is `SLICE-003`'s), no outcome and no proof are written, and nothing is sent. Built before signature: the rows
-- it uses are proposals (state-machines.md sections 9 and 9.1), the guards below admit each move only beside the row that proves it, and an officer, an assisted start, an
-- offline start and an automatic start do not exist. No table is new, so there is no snapshot.
--> statement-breakpoint
-- THE GUARD OF A RUN, restated from its last definition (0214): as before, and the start's move, `DISPATCHED -> IN_PROGRESS`, for every writer.
CREATE OR REPLACE FUNCTION melarc.delivery_run_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  cancelling boolean := OLD.state = 'DRAFT' AND NEW.state = 'CANCELLED';
  reopening boolean := OLD.state = 'CANCELLED' AND NEW.state = 'DRAFT';
  dispatching boolean := OLD.state = 'DRAFT' AND NEW.state = 'DISPATCHED';
  recalling boolean := OLD.state = 'DISPATCHED' AND NEW.state = 'DRAFT';
  starting boolean := OLD.state = 'DISPATCHED' AND NEW.state = 'IN_PROGRESS';
  reason_needs_note boolean;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.code IS DISTINCT FROM OLD.code
     OR NEW.responsible_hub_id IS DISTINCT FROM OLD.responsible_hub_id
     OR NEW.service_date IS DISTINCT FROM OLD.service_date
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'a delivery run keeps its identity, its hub and its service date' USING ERRCODE = '23514';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state AND NOT (cancelling OR reopening OR dispatching OR recalling OR starting) THEN
    RAISE EXCEPTION 'a delivery run does not change its state yet: each move arrives with the operation that makes it' USING ERRCODE = '23514';
  END IF;
  -- THE RECEIPT (task D2): a draft becomes dispatched by the receipt of its approved load and by nothing else, as the system under the plan's capability,
  -- beside the active receipt this transaction wrote for the run's rider, and nothing of the run changes with it but its dispatch time.
  IF dispatching THEN
    IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_plan' OR current_user <> 'melarc_owner'
       OR NEW.dispatched_at IS NULL OR NEW.assigned_rider_id IS NULL
       OR (pg_catalog.to_jsonb(NEW) - 'version' - 'state' - 'dispatched_at') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'state' - 'dispatched_at')
       OR NOT EXISTS (SELECT 1 FROM public.delivery_run_receipt AS x
                       WHERE x.delivery_run_id = NEW.id AND x.state = 'ACTIVE' AND x.rider_id = NEW.assigned_rider_id AND x.received_at = pg_catalog.transaction_timestamp()) THEN
      RAISE EXCEPTION 'a delivery run is dispatched by the receipt of its approved load and by nothing else' USING ERRCODE = '23514';
    END IF;
  END IF;
  -- THE RECALL (task D2 part 2; state-machines.md section 9.1, proposed): a dispatched run returns to draft by the completion of the recall of its load and by nothing else,
  -- as the system under the plan's capability, beside the recall this transaction completed, and nothing of the run changes with it but its dispatch time, which is cleared.
  IF recalling THEN
    IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_plan' OR current_user <> 'melarc_owner'
       OR NEW.dispatched_at IS NOT NULL
       OR (pg_catalog.to_jsonb(NEW) - 'version' - 'state' - 'dispatched_at') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'state' - 'dispatched_at')
       OR NOT EXISTS (SELECT 1 FROM public.delivery_run_recall AS c
                       WHERE c.delivery_run_id = NEW.id AND c.state = 'COMPLETED' AND c.completed_at = pg_catalog.transaction_timestamp()) THEN
      RAISE EXCEPTION 'a dispatched run returns to draft by the recall of its load and by nothing else' USING ERRCODE = '23514';
    END IF;
  END IF;
  -- THE START (task D3; state-machines.md section 9.1): a dispatched run is in progress by the start of its assigned rider and by nothing else, as the system under the plan's
  -- capability, at the moment of this transaction, beside the parcels of the run's active receipt that this transaction sent out, with no recall open and no dispute of the
  -- receipt open, and nothing of the run changes with it but its state and its start time.
  IF starting THEN
    IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_plan' OR current_user <> 'melarc_owner'
       OR NEW.started_at IS DISTINCT FROM pg_catalog.transaction_timestamp() OR OLD.started_at IS NOT NULL
       OR (pg_catalog.to_jsonb(NEW) - 'version' - 'state' - 'started_at') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'state' - 'started_at')
       OR NOT EXISTS (SELECT 1 FROM public.delivery_run_receipt_parcel AS x JOIN public.delivery_run_receipt AS y ON y.id = x.receipt_id
                       WHERE y.delivery_run_id = NEW.id AND y.state = 'ACTIVE' AND y.rider_id = NEW.assigned_rider_id AND x.departed_at = pg_catalog.transaction_timestamp())
       OR EXISTS (SELECT 1 FROM public.delivery_run_recall AS c WHERE c.delivery_run_id = NEW.id AND c.state = 'OPEN')
       OR EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS d WHERE d.delivery_run_id = NEW.id AND d.state = 'OPEN' AND d.receipt_id IS NOT NULL) THEN
      RAISE EXCEPTION 'a dispatched run starts by the start of its assigned rider and by nothing else' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF cancelling THEN
    IF NEW.assigned_rider_id IS DISTINCT FROM OLD.assigned_rider_id OR NEW.released_for_confirmation_at IS DISTINCT FROM OLD.released_for_confirmation_at THEN
      RAISE EXCEPTION 'a cancellation keeps the run as it was' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM public.delivery_stop AS s WHERE s.delivery_run_id = NEW.id AND s.released_at IS NULL) THEN
      RAISE EXCEPTION 'a cancelled delivery run holds no parcel' USING ERRCODE = '23514';
    END IF;
    SELECT rc.requires_note INTO reason_needs_note FROM public.reason_code AS rc
     WHERE rc.domain = 'DELIVERY_RUN_CANCELLATION' AND rc.active AND rc.code = (NEW.cancellation_snapshot ->> 'reason_code');
    IF NOT FOUND THEN
      RAISE EXCEPTION 'a draft is cancelled for a reason of the catalogue' USING ERRCODE = '23514', DETAIL = 'reason=REASON_NOT_ACTIVE', HINT = 'rule=cancellation_reason';
    END IF;
    IF reason_needs_note AND pg_catalog.btrim(coalesce(NEW.cancellation_snapshot ->> 'note', '')) = '' THEN
      RAISE EXCEPTION 'the reason of the cancellation asks for a note' USING ERRCODE = '23514', DETAIL = 'reason=REASON_REQUIRED', HINT = 'rule=cancellation_reason';
    END IF;
  END IF;
  IF reopening THEN
    IF NEW.released_for_confirmation_at IS NOT NULL THEN
      RAISE EXCEPTION 'a reopened delivery run is released for its calls again' USING ERRCODE = '23514';
    END IF;
    IF NEW.assigned_rider_id IS NOT NULL AND NEW.assigned_rider_id IS DISTINCT FROM OLD.assigned_rider_id THEN
      RAISE EXCEPTION 'a reopened delivery run keeps its rider or has none' USING ERRCODE = '23514';
    END IF;
    IF NEW.service_date < (pg_catalog.transaction_timestamp() AT TIME ZONE 'Africa/Accra')::date THEN
      RAISE EXCEPTION 'a delivery run of a day that has passed is not reopened' USING ERRCODE = '23514', DETAIL = 'reason=SERVICE_DATE_NOT_PERMITTED', HINT = 'rule=past';
    END IF;
  END IF;
  IF OLD.state IN ('COMPLETED', 'CANCELLED') AND NOT reopening
     AND (pg_catalog.to_jsonb(NEW) - 'version') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version') THEN
    RAISE EXCEPTION 'a completed or cancelled delivery run is frozen' USING ERRCODE = '23514';
  END IF;
  IF OLD.state <> 'DRAFT' AND NOT reopening
     AND (NEW.assigned_rider_id IS DISTINCT FROM OLD.assigned_rider_id OR NEW.assigned_at IS DISTINCT FROM OLD.assigned_at) THEN
    RAISE EXCEPTION 'the rider of a delivery run is set while it is a draft' USING ERRCODE = '23514';
  END IF;
  IF OLD.released_for_confirmation_at IS NOT NULL AND NOT reopening
     AND (NEW.released_for_confirmation_at IS DISTINCT FROM OLD.released_for_confirmation_at
          OR NEW.released_for_confirmation_by IS DISTINCT FROM OLD.released_for_confirmation_by) THEN
    RAISE EXCEPTION 'the release of a delivery run is written once' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.delivery_run_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.delivery_run_guard() FROM PUBLIC;
--> statement-breakpoint
-- THE GUARD OF AN ORDER, restated from its last definition (0214): as before, and the start's move to OUT_FOR_DELIVERY, for every writer.
CREATE OR REPLACE FUNCTION melarc.order_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  intake public.pickup_intake%ROWTYPE;
  parcel public.intake_parcel%ROWTYPE;
  request public.pickup_request%ROWTYPE;
  first_origin jsonb;
  cited uuid[];
  stored integer;
  summed bigint;
  components jsonb;
  change public.order_terms_change%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'an order is never removed' USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'INSERT' THEN
    SELECT * INTO intake FROM public.pickup_intake AS i WHERE i.id = NEW.pickup_intake_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'an order is made for an intake' USING ERRCODE = '23514';
    END IF;
    SELECT * INTO request FROM public.pickup_request AS r WHERE r.id = intake.pickup_request_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'an order is made for the request its intake was opened for' USING ERRCODE = '23514';
    END IF;
    -- The hub, the sender and the moment are the intake's, the request's and the database's, whatever the writer gave.
    NEW.responsible_hub_id := intake.responsible_hub_id;
    NEW.vendor_organization_id := request.vendor_organization_id;
    NEW.ad_hoc_sender_id := request.ad_hoc_sender_id;
    NEW.created_at := pg_catalog.clock_timestamp();
    NEW.version := 1;
    NEW.terms_changes := 0;
    IF NEW.commercial_state IS NOT NULL OR NEW.locked_price_minor IS NOT NULL OR NEW.locked_at IS NOT NULL OR NEW.payer_allocation IS NOT NULL THEN
      RAISE EXCEPTION 'an order is made unfrozen: its price is frozen by a later act of the database, when its parcel has arrived' USING ERRCODE = '23514';
    END IF;
    IF NEW.fulfilment_state <> 'AWAITING_RECIPIENT_CONFIRMATION' OR NEW.delivery_attempt_count <> 0 OR NEW.delivery_date_override IS NOT NULL THEN
      RAISE EXCEPTION 'an order begins at the beginning of its life' USING ERRCODE = '23514';
    END IF;

    -- The parcel and the intake. A checked-in intake's order is made for one of its parcels; a blind-count intake has none.
    IF intake.receiving_mode = 'PHOTO_CHECK_IN' THEN
      IF NEW.intake_parcel_id IS NULL THEN
        RAISE EXCEPTION 'an order of an intake that is checked in against door photos is made for one of its parcels' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=parcel_required';
      END IF;
      SELECT * INTO parcel FROM public.intake_parcel AS p WHERE p.id = NEW.intake_parcel_id AND p.pickup_intake_id = NEW.pickup_intake_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'an order is made for a parcel of its own intake' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=unknown_parcel';
      END IF;
      IF parcel.state = 'VOID' THEN
        RAISE EXCEPTION 'a parcel taken back has no order' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=parcel_void';
      END IF;
      IF parcel.state = 'MISSING' THEN
        RAISE EXCEPTION 'a parcel that is missing is never priced or dispatched' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=parcel_missing';
      END IF;
      IF EXISTS (SELECT 1 FROM public."order" AS o WHERE o.intake_parcel_id = NEW.intake_parcel_id AND o.commercial_state IS DISTINCT FROM 'REVERSED') THEN
        RAISE EXCEPTION 'a parcel has one order' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=parcel_ordered';
      END IF;
      IF parcel.state = 'EXPECTED' AND intake.state <> 'AWAITING_COUNT' THEN
        RAISE EXCEPTION 'an order for a parcel that has not been checked in waits for it while the vendor''s check-in is open' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=check_in_finished';
      END IF;
      IF parcel.state = 'ARRIVED' AND intake.state NOT IN ('READY_FOR_ITEMIZATION', 'ITEMIZING') THEN
        RAISE EXCEPTION 'an order for a parcel that has arrived is made once the vendor''s check-in is finished and cleared' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT',
          HINT = CASE intake.state WHEN 'AWAITING_COUNT' THEN 'rule=check_in_open' WHEN 'RECONCILIATION_REQUIRED' THEN 'rule=reconciliation_open' ELSE 'rule=intake_not_ready' END;
      END IF;
    ELSE
      IF NEW.intake_parcel_id IS NOT NULL THEN
        RAISE EXCEPTION 'an intake that is counted blind has no parcel to make an order for' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=parcel_not_allowed';
      END IF;
      IF intake.state NOT IN ('READY_FOR_ITEMIZATION', 'ITEMIZING') THEN
        RAISE EXCEPTION 'an order is made once the intake is counted and cleared for itemization' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT',
          HINT = CASE intake.state WHEN 'AWAITING_COUNT' THEN 'rule=intake_not_counted' WHEN 'RECONCILIATION_REQUIRED' THEN 'rule=reconciliation_open' ELSE 'rule=intake_not_ready' END;
      END IF;
    END IF;

    PERFORM melarc.order_content_check(NEW, intake.responsible_hub_id);

    -- The origin zone is the request's, resolved once: every order of an intake carries the same (AC-SLICE-001-57).
    SELECT o.origin_zone_snapshot INTO first_origin FROM public."order" AS o WHERE o.pickup_intake_id = NEW.pickup_intake_id ORDER BY o.created_at, o.id LIMIT 1;
    IF FOUND AND first_origin IS DISTINCT FROM NEW.origin_zone_snapshot THEN
      RAISE EXCEPTION 'the origin zone is the request''s, resolved once: every order of an intake carries the same' USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  -- A reversed order is history: it is kept as it was.
  IF OLD.commercial_state = 'REVERSED' THEN
    RAISE EXCEPTION 'a reversed order is history and is kept as it was' USING ERRCODE = '23514';
  END IF;
  -- THE TERMS OF A CONFIRMED ORDER MOVE BY AN APPROVED CHANGE (S1.39g; migration 0129): the counter of the approved changes rises by one, beside the approved change of this very transaction, on the version that was
  -- read, while the order has not been paid for, reserved or dispatched; with it, for a repricing, move the portions of the price in force and the commercial state the gate gives them, and nothing else of the order.
  -- The locked price, its components and every snapshot are never rewritten: what changed is a linked debit or credit, the row of the change.
  IF NEW.terms_changes IS DISTINCT FROM OLD.terms_changes THEN
    IF OLD.locked_at IS NULL OR NEW.terms_changes <> OLD.terms_changes + 1
       OR OLD.commercial_state IS NULL OR OLD.commercial_state NOT IN ('NO_VENDOR_CHARGE', 'PAYMENT_REQUIRED')
       OR OLD.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') THEN
      RAISE EXCEPTION 'the terms of an order change by one approved change at a time, while it has not been paid for, reserved or dispatched' USING ERRCODE = '23514';
    END IF;
    IF (pg_catalog.to_jsonb(NEW) - 'version' - 'terms_changes' - 'payer_allocation' - 'commercial_state') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'terms_changes' - 'payer_allocation' - 'commercial_state') THEN
      RAISE EXCEPTION 'a change of terms moves the counter, the portions and the commercial state of the order and nothing else' USING ERRCODE = '23514';
    END IF;
    SELECT * INTO change FROM public.order_terms_change AS c
     WHERE c.order_id = NEW.id AND c.state = 'APPROVED' AND c.sequence = NEW.terms_changes AND c.decided_at = pg_catalog.transaction_timestamp() AND c.order_version = OLD.version;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'the terms of an order change only by a change that was approved in this transaction, on the version that was read' USING ERRCODE = '23514';
    END IF;
    IF NEW.payer_allocation IS DISTINCT FROM change.resulting_allocation OR NEW.commercial_state IS DISTINCT FROM change.resulting_commercial_state THEN
      RAISE EXCEPTION 'the order takes the portions and the commercial state its approved change wrote' USING ERRCODE = '23514';
    END IF;
    IF (NEW.payer_allocation ->> 'sender_minor') IS NULL OR (NEW.payer_allocation ->> 'sender_minor') !~ '^[0-9]+$'
       OR (NEW.payer_allocation ->> 'recipient_minor') IS NULL OR (NEW.payer_allocation ->> 'recipient_minor') !~ '^[0-9]+$'
       OR (NEW.payer_allocation ->> 'sender_minor')::bigint + (NEW.payer_allocation ->> 'recipient_minor')::bigint <> melarc.order_price_in_force(NEW.id) THEN
      RAISE EXCEPTION 'the portions add up to the price in force' USING ERRCODE = '23514';
    END IF;
    IF NEW.commercial_state IS DISTINCT FROM (CASE WHEN (NEW.payer_allocation ->> 'sender_minor')::bigint = 0 THEN 'NO_VENDOR_CHARGE' ELSE 'PAYMENT_REQUIRED' END) THEN
      RAISE EXCEPTION 'the commercial gate is re-run from the portions: zero is NO_VENDOR_CHARGE, above zero is PAYMENT_REQUIRED' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  -- THE REVERSAL OF AN ARRIVAL: the order moves to REVERSED, once, while it is confirmed and has not been paid for, reserved or dispatched, beside the record of the reversal made in this transaction, and nothing else
  -- of it moves.
  IF NEW.commercial_state IS NOT DISTINCT FROM 'REVERSED' THEN
    IF OLD.locked_at IS NULL OR OLD.commercial_state NOT IN ('PRICED', 'NO_VENDOR_CHARGE', 'PAYMENT_REQUIRED') OR NOT melarc.order_reversed_here(NEW.id) THEN
      RAISE EXCEPTION 'an order is reversed only by the reversal of its arrival, while it is confirmed and has not been paid for, reserved or dispatched' USING ERRCODE = '23514';
    END IF;
    IF (pg_catalog.to_jsonb(NEW) - 'version' - 'commercial_state') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'commercial_state') THEN
      RAISE EXCEPTION 'a reversal changes the state of the order and nothing else' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  -- THE CORRECTION OF THE RECIPIENT OF A CONFIRMED ORDER (Run F, D-S7-1; migration 0124): the name, the phone and an address that leaves the zone and the price as they are change while the order has not been paid for,
  -- reserved or dispatched, on the version that was read, beside the record of the correction made in this transaction, and nothing else of the order moves with it. NO ORDER IS PAID FOR, RESERVED OR DISPATCHED YET in this
  -- slice (an order is PRICED, NO_VENDOR_CHARGE or PAYMENT_REQUIRED, and awaits or is ready for dispatch, until a later task moves it): the states are named so that the task that adds one has to decide what a correction
  -- then is, and the guard refuses it until it has.
  IF OLD.locked_at IS NOT NULL AND NEW.recipient IS DISTINCT FROM OLD.recipient THEN
    IF (pg_catalog.to_jsonb(NEW) - 'version' - 'recipient') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'recipient') THEN
      RAISE EXCEPTION 'a correction of the recipient changes the recipient and nothing else' USING ERRCODE = '23514';
    END IF;
    IF OLD.commercial_state IS NULL OR OLD.commercial_state NOT IN ('PRICED', 'NO_VENDOR_CHARGE', 'PAYMENT_REQUIRED')
       OR OLD.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH')
       OR NOT melarc.order_recipient_corrected_here(NEW.id, OLD.version) THEN
      RAISE EXCEPTION 'the recipient of a confirmed order is corrected only while it has not been paid for, reserved or dispatched, on the version that was read, and with the record of the correction' USING ERRCODE = '23514';
    END IF;
    -- THE RECORD IS THE CORRECTION (Run G1, Part 1, item 6): the recipient the order takes is the one the record of this transaction says it became, and the one it leaves is the one that record says it was. A record of
    -- some other change, or of another recipient, beside the update proves nothing: it is a record of what was not done.
    IF NOT EXISTS (
      SELECT 1 FROM public.order_amendment AS a
       WHERE a.order_id = NEW.id AND a.kind = 'RECIPIENT_CORRECTION' AND a.order_version = OLD.version AND a.amended_at = pg_catalog.transaction_timestamp()
         AND a.before = pg_catalog.jsonb_build_object('recipient', OLD.recipient) AND a.after = pg_catalog.jsonb_build_object('recipient', NEW.recipient)
    ) THEN
      RAISE EXCEPTION 'a correction of the recipient moves it from what its record says it was to what its record says it became' USING ERRCODE = '23514';
    END IF;
    -- THE PLACE DOES NOT MOVE IN A CORRECTION: the name, the phone and the text of the address (with its landmark) are what a correction restates; the map link, the coordinates and every other member of the place
    -- the order holds stay as they were, and the zone snapshot never moved (nothing else of the order does, above). A change of where the order goes is a checker's request (S1.39g), not a correction.
    IF (NEW.recipient #- '{name}' #- '{phone}' #- '{phone_as_entered}' #- '{location,address}' #- '{location,landmark}') IS DISTINCT FROM (OLD.recipient #- '{name}' #- '{phone}' #- '{phone_as_entered}' #- '{location,address}' #- '{location,landmark}') THEN
      RAISE EXCEPTION 'a correction of the recipient changes the name, the phone and the text of the address and not the place the order holds' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  -- THE AMENDMENT OF AN ORDER THAT IS NOT CONFIRMED: what the officer transcribed changes only while the price is not frozen, on the version that was read, beside the record of the amendment made in this
  -- transaction; nothing that is not transcribed moves with it, and the content rules are the ones of an order that is made.
  IF melarc.order_editable(NEW) IS DISTINCT FROM melarc.order_editable(OLD) THEN
    IF OLD.locked_at IS NOT NULL OR NEW.locked_at IS NOT NULL OR NEW.commercial_state IS NOT NULL OR NOT melarc.order_amended_here(NEW.id, OLD.version) THEN
      RAISE EXCEPTION 'an order is amended only while its price is not frozen, on the version that was read, and with the record of the amendment' USING ERRCODE = '23514';
    END IF;
    IF melarc.order_fixed(NEW) IS DISTINCT FROM melarc.order_fixed(OLD) THEN
      RAISE EXCEPTION 'an amendment changes what was transcribed and nothing else' USING ERRCODE = '23514';
    END IF;
    PERFORM melarc.order_content_check(NEW, OLD.responsible_hub_id);
    RETURN NEW;
  END IF;
  -- THE START (SLICE-002, task D3; state-machines.md section 9): an assigned order goes out for delivery by the start of the run it is on, as the system under the plan's
  -- capability, beside the receipt parcel of the run's active receipt that this transaction sent out and the run this transaction started, and nothing else of the order
  -- changes with it. The Rider's start is the one writer.
  IF NEW.fulfilment_state IS DISTINCT FROM OLD.fulfilment_state AND OLD.fulfilment_state = 'ASSIGNED' AND NEW.fulfilment_state = 'OUT_FOR_DELIVERY' THEN
    IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_plan' OR current_user <> 'melarc_owner'
       OR OLD.lane IS DISTINCT FROM 'DOORSTEP'
       OR (pg_catalog.to_jsonb(NEW) - 'version' - 'fulfilment_state') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'fulfilment_state')
       OR NOT EXISTS (SELECT 1 FROM public.delivery_run_receipt_parcel AS x JOIN public.delivery_run_receipt AS y ON y.id = x.receipt_id JOIN public.delivery_run AS r ON r.id = y.delivery_run_id
                       WHERE x.order_id = NEW.id AND y.state = 'ACTIVE' AND x.departed_at = pg_catalog.transaction_timestamp()
                         AND r.state = 'IN_PROGRESS' AND r.started_at = pg_catalog.transaction_timestamp()) THEN
      RAISE EXCEPTION 'an order goes out for delivery by the start of the run it is on and by nothing else' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  -- THE RECALL (SLICE-002, task D2 part 2; state-machines.md section 9, proposed): an assigned order returns to the state it held before the receipt (ready, or awaiting its call for
  -- a parcel Ops carried) once the hub has verified it back, as the system under the plan's capability, beside the receipt parcel this transaction marked restored to that
  -- very state, and nothing else of the order changes with it. A parcel not verified back does not move.
  IF NEW.fulfilment_state IS DISTINCT FROM OLD.fulfilment_state AND OLD.fulfilment_state = 'ASSIGNED'
     AND NEW.fulfilment_state IN ('READY_FOR_DISPATCH', 'AWAITING_RECIPIENT_CONFIRMATION') THEN
    IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_plan' OR current_user <> 'melarc_owner'
       OR OLD.lane IS DISTINCT FROM 'DOORSTEP'
       OR (pg_catalog.to_jsonb(NEW) - 'version' - 'fulfilment_state') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'fulfilment_state')
       OR NOT EXISTS (SELECT 1 FROM public.delivery_run_receipt_parcel AS x
                       WHERE x.order_id = NEW.id AND x.restored_at = pg_catalog.transaction_timestamp() AND x.restored_to = NEW.fulfilment_state) THEN
      RAISE EXCEPTION 'an order returns from assigned by the recall of its load, once the hub has verified it back, and by nothing else' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  -- THE RECEIPT (SLICE-002, task D2; state-machines.md section 9): an order becomes ASSIGNED, from READY_FOR_DISPATCH or, for a parcel Ops carried, from
  -- AWAITING_RECIPIENT_CONFIRMATION, by the receipt of the load it is in, as the system under the plan's capability, beside the receipt parcel this
  -- transaction wrote for it, and nothing else of the order changes with it.
  IF NEW.fulfilment_state IS DISTINCT FROM OLD.fulfilment_state AND NEW.fulfilment_state = 'ASSIGNED'
     AND OLD.fulfilment_state IN ('READY_FOR_DISPATCH', 'AWAITING_RECIPIENT_CONFIRMATION') THEN
    IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_plan' OR current_user <> 'melarc_owner'
       OR OLD.lane IS DISTINCT FROM 'DOORSTEP'
       OR (pg_catalog.to_jsonb(NEW) - 'version' - 'fulfilment_state') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'fulfilment_state')
       OR NOT EXISTS (SELECT 1 FROM public.delivery_run_receipt_parcel AS x JOIN public.delivery_run_receipt AS y ON y.id = x.receipt_id
                       WHERE x.order_id = NEW.id AND y.state = 'ACTIVE' AND x.created_at = pg_catalog.transaction_timestamp() AND x.previous_fulfilment_state = OLD.fulfilment_state) THEN
      RAISE EXCEPTION 'an order is assigned by the receipt of the load it is in and by nothing else' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  -- THE CLEARANCE FOR DISPATCH AND THE RETURN FROM IT (SLICE-002, tasks B1 and B4; state-machines.md section 9): a doorstep order moves from
  -- AWAITING_RECIPIENT_CONFIRMATION to READY_FOR_DISPATCH while its recipient's confirmation is CONFIRMED and it is commercially cleared
  -- (CREDIT_RESERVED, PREPAID or NO_VENDOR_CHARGE), and back only beside the version of the facts that changed, with a confirmation that no longer
  -- stands. Nothing else of it moves with either, and no other move of its fulfilment is made yet: each arrives with the operation that makes it.
  IF NEW.fulfilment_state IS DISTINCT FROM OLD.fulfilment_state THEN
    IF OLD.lane IS DISTINCT FROM 'DOORSTEP'
       OR NOT ((OLD.fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' AND NEW.fulfilment_state = 'READY_FOR_DISPATCH')
            OR (OLD.fulfilment_state = 'READY_FOR_DISPATCH' AND NEW.fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION')) THEN
      RAISE EXCEPTION 'the fulfilment of an order moves by the act that moves it: a doorstep order is cleared for dispatch by its recipient''s confirmation, and no other move is made yet' USING ERRCODE = '23514';
    END IF;
    IF (pg_catalog.to_jsonb(NEW) - 'version' - 'fulfilment_state') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'fulfilment_state') THEN
      RAISE EXCEPTION 'the clearance for dispatch moves the fulfilment of the order and nothing else' USING ERRCODE = '23514';
    END IF;
    IF NEW.fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' AND melarc.principal_type() IS NOT DISTINCT FROM 'SYSTEM'
       AND melarc.task_capability() IS NOT DISTINCT FROM 'recipient_call' THEN
      -- The delivery-day call that did not confirm (task B6): only beside that call, with a confirmation that no longer stands.
      IF NOT EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS a
                      WHERE a.order_id = NEW.id AND a.pre_dispatch_outcome <> 'confirmed' AND NOT a.superseded
                        AND a.xmin::text = (pg_catalog.pg_current_xact_id()::text::bigint % 4294967296)::text)
         OR EXISTS (SELECT 1 FROM public.recipient_confirmation AS c WHERE c.order_id = NEW.id AND c.state = 'CONFIRMED') THEN
        RAISE EXCEPTION 'an order returns to await its recipient only when what the recipient confirmed changed' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;
    IF NEW.fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' THEN
      IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'confirmation_reset'
         OR NOT EXISTS (SELECT 1 FROM public.recipient_contact_version AS v WHERE v.order_id = NEW.id AND v.created_at = pg_catalog.transaction_timestamp())
         OR EXISTS (SELECT 1 FROM public.recipient_confirmation AS c WHERE c.order_id = NEW.id AND c.state = 'CONFIRMED') THEN
        RAISE EXCEPTION 'an order returns to await its recipient only when what the recipient confirmed changed' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;
    IF OLD.commercial_state IS NULL OR OLD.commercial_state NOT IN ('CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE') THEN
      RAISE EXCEPTION 'an order is cleared for dispatch once it is commercially cleared' USING ERRCODE = '23514', DETAIL = 'reason=ORDER_NOT_COMMERCIALLY_CLEARED';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.recipient_confirmation AS c WHERE c.order_id = NEW.id AND c.state = 'CONFIRMED') THEN
      RAISE EXCEPTION 'a doorstep order is cleared for dispatch once its recipient has confirmed' USING ERRCODE = '23514', DETAIL = 'reason=RECIPIENT_NOT_CONFIRMED';
    END IF;
    RETURN NEW;
  END IF;
  -- An update. So far an order takes one change: the freeze of its price. Nothing else about it is moved.
  IF (pg_catalog.to_jsonb(NEW) - 'version' - 'locked_price_minor' - 'locked_at' - 'payer_allocation' - 'commercial_state')
     IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'locked_price_minor' - 'locked_at' - 'payer_allocation' - 'commercial_state') THEN
    RAISE EXCEPTION 'an order is kept as it was: the freeze of its price is the one change it takes so far' USING ERRCODE = '23514';
  END IF;
  IF OLD.locked_at IS NOT NULL THEN
    IF NEW.locked_price_minor IS DISTINCT FROM OLD.locked_price_minor OR NEW.locked_at IS DISTINCT FROM OLD.locked_at THEN
      RAISE EXCEPTION 'a locked price is never rewritten: a correction is a linked adjustment' USING ERRCODE = '23514';
    END IF;
    IF NEW.payer_allocation IS DISTINCT FROM OLD.payer_allocation THEN
      -- The portions of a locked price move only to what a payer correction decided in this very transaction wrote, for this order, with the commercial gate re-run from the new portions: the zero branch first.
      IF NOT EXISTS (
        SELECT 1 FROM public.payer_correction AS c
         WHERE c.order_id = NEW.id AND c.state = 'APPROVED' AND c.decided_at = pg_catalog.transaction_timestamp()
           AND c.resulting_allocation = NEW.payer_allocation AND c.resulting_commercial_state IS NOT DISTINCT FROM NEW.commercial_state
      ) THEN
        RAISE EXCEPTION 'the portions of a locked price change only by a payer correction that was approved' USING ERRCODE = '23514';
      END IF;
      IF OLD.commercial_state IS NULL OR OLD.commercial_state NOT IN ('NO_VENDOR_CHARGE', 'PAYMENT_REQUIRED') THEN
        RAISE EXCEPTION 'the portions of a price that has been paid for or reserved are not corrected here' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_progressed';
      END IF;
      -- THE PAYER DOES NOT MOVE ONCE THE ORDER IS PAST DISPATCH (SLICE-002, task B4; the Product Owner, 14 December 2026): the amount recorded at
      -- the receipt stands, whatever asked for the change.
      IF OLD.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') THEN
        RAISE EXCEPTION 'the portions of an order that has been dispatched are not corrected' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_dispatched';
      END IF;
      IF (NEW.payer_allocation ->> 'sender_minor') IS NULL OR (NEW.payer_allocation ->> 'sender_minor') !~ '^[0-9]+$'
         OR (NEW.payer_allocation ->> 'recipient_minor') IS NULL OR (NEW.payer_allocation ->> 'recipient_minor') !~ '^[0-9]+$'
         OR (NEW.payer_allocation ->> 'sender_minor')::bigint + (NEW.payer_allocation ->> 'recipient_minor')::bigint <> melarc.order_price_in_force(NEW.id) THEN
        RAISE EXCEPTION 'the portions of the price in force add up to it' USING ERRCODE = '23514';
      END IF;
      IF NEW.commercial_state IS DISTINCT FROM (CASE WHEN (NEW.payer_allocation ->> 'sender_minor')::bigint = 0 THEN 'NO_VENDOR_CHARGE' ELSE 'PAYMENT_REQUIRED' END) THEN
        RAISE EXCEPTION 'the commercial gate is re-run from the new portions: zero is NO_VENDOR_CHARGE, above zero is PAYMENT_REQUIRED' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW.commercial_state IS DISTINCT FROM OLD.commercial_state THEN
      -- The commercial gate: made once, from PRICED, by the resolved vendor portion alone (zero is tested first and reads nothing of the account), to one of the two outcomes D-12 leaves.
      IF OLD.commercial_state IS DISTINCT FROM 'PRICED' THEN
        RAISE EXCEPTION 'the commercial gate is run once, from PRICED' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=gate_already_run';
      END IF;
      IF (OLD.payer_allocation ->> 'sender_minor')::bigint = 0 THEN
        IF NEW.commercial_state IS DISTINCT FROM 'NO_VENDOR_CHARGE' THEN
          RAISE EXCEPTION 'a resolved vendor portion of zero is NO_VENDOR_CHARGE' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW.commercial_state IS DISTINCT FROM 'PAYMENT_REQUIRED' THEN
        RAISE EXCEPTION 'a vendor portion above zero, with no allowance to reserve it against, is PAYMENT_REQUIRED' USING ERRCODE = '23514';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.locked_price_minor IS NULL THEN
    RETURN NEW;
  END IF;

  -- The freeze.
  SELECT * INTO intake FROM public.pickup_intake AS i WHERE i.id = OLD.pickup_intake_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'an order is frozen for an intake the officer''s hubs show' USING ERRCODE = '23514';
  END IF;
  IF OLD.intake_parcel_id IS NOT NULL THEN
    SELECT * INTO parcel FROM public.intake_parcel AS p WHERE p.id = OLD.intake_parcel_id;
    IF NOT FOUND OR parcel.state <> 'ARRIVED' THEN
      RAISE EXCEPTION 'an order is frozen once its parcel has arrived' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=parcel_not_arrived';
    END IF;
  END IF;
  IF intake.state = 'AWAITING_COUNT' THEN
    RAISE EXCEPTION 'an order is frozen once the vendor''s check-in is finished: a parcel tapped while it is open can still be taken back' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=check_in_open';
  END IF;
  IF NEW.commercial_state IS DISTINCT FROM 'PRICED' THEN
    RAISE EXCEPTION 'a frozen order enters its commercial machine at PRICED' USING ERRCODE = '23514';
  END IF;
  IF NEW.locked_price_minor IS DISTINCT FROM (OLD.price_components_snapshot ->> 'total_minor')::integer THEN
    RAISE EXCEPTION 'the locked price is the price that was calculated' USING ERRCODE = '23514';
  END IF;
  IF (NEW.payer_allocation ->> 'sender_minor') IS NULL OR (NEW.payer_allocation ->> 'sender_minor') !~ '^[0-9]+$'
     OR (NEW.payer_allocation ->> 'recipient_minor') IS NULL OR (NEW.payer_allocation ->> 'recipient_minor') !~ '^[0-9]+$'
     OR (NEW.payer_allocation ->> 'sender_minor')::bigint + (NEW.payer_allocation ->> 'recipient_minor')::bigint <> NEW.locked_price_minor THEN
    RAISE EXCEPTION 'the portions of the locked price add up to it' USING ERRCODE = '23514';
  END IF;
  NEW.locked_at := pg_catalog.clock_timestamp();
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.order_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.order_guard() FROM PUBLIC;
--> statement-breakpoint
-- THE START, the one function. Judged as the rider the run is assigned to, under the run's lock and then the orders' (in identifier order) and the rider's own, which are the
-- locks of every writer of what is judged here. A run that is not the rider's and one that does not exist are one answer; a run never received, already started, with a
-- recall or a dispute open, or with nothing left to send is `STATE_CONFLICT` and writes nothing. Returns the number of parcels that went out.
CREATE FUNCTION melarc.start_delivery_run(p_run uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  me uuid := melarc.current_rider_id();
  run public.delivery_run%ROWTYPE;
  receipt public.delivery_run_receipt%ROWTYPE;
  failures text[];
  today date := (pg_catalog.clock_timestamp() AT TIME ZONE 'Africa/Accra')::date;
  orders uuid[];
  departing integer;
  moment timestamptz := pg_catalog.transaction_timestamp();
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'RIDER' OR NOT melarc.holds_run_work_key() THEN
    RAISE EXCEPTION 'a run is started by the rider it is assigned to' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.delivery_run AS r WHERE r.id = p_run AND r.assigned_rider_id = me FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such delivery run' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_run';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT r.* INTO run FROM public.delivery_run AS r WHERE r.id = p_run;
  IF run.state = 'IN_PROGRESS' THEN
    RAISE EXCEPTION 'the run has started' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_started';
  END IF;
  IF run.state <> 'DISPATCHED' THEN
    RAISE EXCEPTION 'a run is started once its load is received' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_received';
  END IF;
  SELECT x.* INTO receipt FROM public.delivery_run_receipt AS x WHERE x.delivery_run_id = p_run AND x.state = 'ACTIVE' AND x.rider_id = me;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the run holds no receipt of the rider''s' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=no_receipt';
  END IF;
  IF EXISTS (SELECT 1 FROM public.delivery_run_recall AS c WHERE c.delivery_run_id = p_run AND c.state = 'OPEN') THEN
    RAISE EXCEPTION 'a run whose load is being recalled is not started' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=recall_open';
  END IF;
  IF EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS d WHERE d.delivery_run_id = p_run AND d.state = 'OPEN' AND d.receipt_id = receipt.id) THEN
    RAISE EXCEPTION 'a run whose receipt is disputed is not started until the dispute is resolved or the load recalled' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=dispute_open';
  END IF;
  IF run.service_date <> today THEN
    RAISE EXCEPTION 'a run is started on its service date' USING ERRCODE = '23514', DETAIL = 'reason=SERVICE_DATE_NOT_PERMITTED',
      HINT = CASE WHEN run.service_date > today THEN 'rule=service_date_not_reached' ELSE 'rule=service_date_passed' END;
  END IF;
  -- The orders that may go out, in identifier order, then the rider's lock (the order of every writer of what is judged): the parcels of the current receipt that were
  -- neither verified back, nor held as not recovered, nor gone already, whose stop is still pending and whose order is still assigned.
  SELECT pg_catalog.array_agg(p.order_id ORDER BY p.order_id) INTO orders
    FROM public.delivery_run_receipt_parcel AS p
    JOIN public.delivery_stop AS s ON s.id = p.stop_id AND s.state = 'PENDING' AND s.released_at IS NULL
   WHERE p.receipt_id = receipt.id AND p.restored_at IS NULL AND p.not_recovered_at IS NULL AND p.departed_at IS NULL;
  PERFORM 1 FROM public."order" AS o WHERE o.id = ANY (coalesce(orders, ARRAY[]::uuid[])) ORDER BY o.id FOR NO KEY UPDATE;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('melarc.delivery_approval.rider:' || me::text, 0));
  -- The fourth checkpoint: the rider, its device and its bike, judged again at the moment of the start.
  PERFORM pg_catalog.set_config('melarc.task_capability', 'rider_readiness', true);
  failures := melarc.rider_readiness_rows(me, run.service_date);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  IF pg_catalog.cardinality(failures) > 0 THEN
    RAISE EXCEPTION 'the rider is not ready' USING ERRCODE = '23514',
      DETAIL = CASE WHEN failures && ARRAY['rider_not_active', 'not_checked_in', 'no_device'] THEN 'reason=RIDER_UNAVAILABLE' ELSE 'reason=NO_SERVICEABLE_MOTORCYCLE' END,
      HINT = 'rule=rider_not_ready';
  END IF;
  UPDATE public.delivery_run_receipt_parcel AS p SET departed_at = moment
    FROM public."order" AS o
   WHERE p.receipt_id = receipt.id AND p.order_id = ANY (coalesce(orders, ARRAY[]::uuid[])) AND o.id = p.order_id AND o.fulfilment_state = 'ASSIGNED';
  GET DIAGNOSTICS departing = ROW_COUNT;
  IF departing = 0 THEN
    RAISE EXCEPTION 'the run has nothing left to send' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=nothing_to_depart';
  END IF;
  UPDATE public.delivery_run SET state = 'IN_PROGRESS', started_at = moment WHERE id = p_run;
  UPDATE public."order" AS o SET fulfilment_state = 'OUT_FOR_DELIVERY'
    FROM public.delivery_run_receipt_parcel AS p WHERE p.receipt_id = receipt.id AND p.departed_at = moment AND o.id = p.order_id;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN departing;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.start_delivery_run(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.start_delivery_run(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.start_delivery_run(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- The rider's own event of its start, in the rider's name, only beside the receipt that holds its run and once the run is in progress.
CREATE POLICY "audit_event_insert_rider_start" ON "audit_event" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'RIDER' THEN actor_type = 'RIDER' AND actor_id = melarc.current_principal_id() AND surface_context = 'RIDER_ANDROID'
      AND coalesce(current_setting('melarc.authorization_key', true), '') = 'dispatch.run.execute'
      AND event_code = 'dispatch.run.started' AND object_type = 'DeliveryRun' AND outcome = 'SUCCEEDED' AND enhanced = false
      AND note IS NULL AND before_after IS NULL AND device_context IS NULL AND actor_bundle IS NULL AND vendor_organization_id IS NULL AND approval_id IS NULL
      AND correlation_id = current_setting('melarc.correlation_id', true)
      AND melarc.rider_is_assigned_to_run("audit_event"."object_id")
      AND EXISTS (SELECT 1 FROM "delivery_run_receipt" AS x
                   WHERE x.id::text = "audit_event"."related_ids" ->> 'delivery_run_receipt_id' AND x.delivery_run_id = "audit_event"."object_id"
                     AND x.responsible_hub_id = "audit_event"."responsible_hub_id" AND x.rider_id = melarc.current_rider_id() AND x.state = 'ACTIVE')
    ELSE false
  END
);
