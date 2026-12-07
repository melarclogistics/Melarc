-- SLICE-002, task A2: THE RECORD OF THE CALL IS MADE WHEN THE HUB CLOSES THE INTAKE (state-machines.md section 9, `→ AWAITING_RECIPIENT_CONFIRMATION`:
-- Intake CLOSED; lane = DOORSTEP; domain-model.md section 6.10 `RecipientConfirmation`: one per doorstep order, made at itemization close, so that
-- the assigned rider can call from a draft run and Ops may call before any run exists). Hand-written throughout: no table changes. Forward of 0172.
--
-- melarc.close_intake is restated from its last definition (0116) with one addition: in the transaction of the close, one recipient_confirmation in
-- AWAITING_ATTEMPT for each DOORSTEP order the close counts, by the rule the close itself counts by (melarc.pickup_intake_close_guard, 0119: an
-- order that is not REVERSED, whose parcel ARRIVED or that has none, the order of a blind-count intake). A third-party order takes no call and
-- gets none; an order made early for a parcel that never arrived is not counted and gets none. A close never makes a second record for an order
-- (ON CONFLICT), and the record a close makes is in the transaction of the close or not at all.
--
-- One narrow policy arm admits the insert: the owner's own statement (which only melarc.close_intake runs as), under the key of the close or of its
-- exception, a record in its first state and nothing else of it set, for a doorstep order of the hub whose intake is closed. The arm names only
-- columns the owner reads under those keys (the order's and the intake's close reads of 0112), the trap 0107 and 0116 name. A second arm lets the
-- same statement read the records of its hubs: an INSERT with a conflict target holds the new row to the read policies too, so without it every
-- record the close made would be refused as unreadable (42501).

CREATE POLICY "recipient_confirmation_insert_at_close" ON "recipient_confirmation" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') IN ('hub.intake.close', 'hub.intake.close_exception')
      AND "recipient_confirmation"."state" = 'AWAITING_ATTEMPT' AND "recipient_confirmation"."escalated_at" IS NULL AND "recipient_confirmation"."refined_location_note" IS NULL
      AND EXISTS (SELECT 1 FROM "order" AS o JOIN "pickup_intake" AS i ON i.id = o.pickup_intake_id
                   WHERE o.id = "recipient_confirmation"."order_id" AND o.responsible_hub_id = "recipient_confirmation"."responsible_hub_id"
                     AND o.lane = 'DOORSTEP' AND i.state = 'CLOSED')
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_confirmation_close_read" ON "recipient_confirmation" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') IN ('hub.intake.close', 'hub.intake.close_exception')
      AND (melarc.hub_scope_mode() = 'ALL' OR "recipient_confirmation"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION melarc.close_intake(p_intake uuid, p_exception_id uuid, p_exception_note text)
RETURNS TABLE (previous_state text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  held public.pickup_intake%ROWTYPE;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('hub.intake.close', 'hub.intake.close_exception') THEN
    RAISE EXCEPTION 'an intake is closed by the officer who holds the key of the close' USING ERRCODE = '42501';
  END IF;
  IF (p_exception_id IS NULL) <> (p_exception_note IS NULL) THEN
    RAISE EXCEPTION 'an exception is its identifier and its reason together' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO held FROM public.pickup_intake AS i WHERE i.id = p_intake FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'there is no such intake in the officer''s hubs' USING ERRCODE = '42501';
  END IF;
  IF held.state NOT IN ('READY_FOR_ITEMIZATION', 'ITEMIZING') THEN
    RAISE EXCEPTION 'an intake is closed once it is cleared for itemizing' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT',
      HINT = CASE held.state
        WHEN 'AWAITING_COUNT' THEN CASE held.receiving_mode WHEN 'PHOTO_CHECK_IN' THEN 'rule=check_in_open' ELSE 'rule=intake_not_counted' END
        WHEN 'RECONCILIATION_REQUIRED' THEN 'rule=reconciliation_open'
        WHEN 'CLOSED' THEN 'rule=already_closed'
        ELSE 'rule=intake_not_ready' END;
  END IF;
  previous_state := held.state;
  IF held.state = 'READY_FOR_ITEMIZATION' THEN
    UPDATE public.pickup_intake SET state = 'ITEMIZING' WHERE id = p_intake;
  END IF;
  UPDATE public.pickup_intake
     SET state = 'CLOSED', closed_at = pg_catalog.clock_timestamp(), closed_by = melarc.current_principal_id(),
         parity_exception_id = p_exception_id, parity_exception_note = p_exception_note
   WHERE id = p_intake;
  -- THE INTAKE IS COMPLETED (OB-S1-143): the envelope that tells the vendor or the sender is written in the transaction of the close, from the request the intake was opened for, and never from what a caller
  -- says. The lane sends it, or holds it back, on its own: a provider that is down never reopens an intake, and a wording that is not approved is held back and not sent.
  INSERT INTO public.outbox (id, event_type, aggregate_type, aggregate_id, responsible_hub_id, vendor_organization_id, originating_principal_type, originating_principal_id, operation_id, correlation_id, payload)
  SELECT pg_catalog.uuidv7(), 'intake.completed', 'PICKUP_REQUEST', held.pickup_request_id, held.responsible_hub_id, r.vendor_organization_id, 'STAFF', melarc.current_principal_id(), 'closeHubIntake',
         pg_catalog.current_setting('melarc.correlation_id', true), pg_catalog.jsonb_build_object('intake', held.id)
    FROM public.pickup_request AS r WHERE r.id = held.pickup_request_id;
  -- THE RECORD OF THE CALL (SLICE-002, task A2): one confirmation awaiting its first call for each doorstep order the close counts, by the close's
  -- own rule of what counts (0119), in the transaction of the close. A third-party order takes no call.
  INSERT INTO public.recipient_confirmation (id, order_id, responsible_hub_id)
  SELECT pg_catalog.uuidv7(), o.id, o.responsible_hub_id
    FROM public."order" AS o
   WHERE o.pickup_intake_id = held.id AND o.lane = 'DOORSTEP' AND o.commercial_state IS DISTINCT FROM 'REVERSED'
     AND (o.intake_parcel_id IS NULL OR EXISTS (SELECT 1 FROM public.intake_parcel AS p WHERE p.id = o.intake_parcel_id AND p.state = 'ARRIVED'))
  ON CONFLICT (order_id) DO NOTHING;
  RETURN NEXT;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.close_intake(uuid, uuid, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.close_intake(uuid, uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.close_intake(uuid, uuid, text) TO melarc_api_runtime;
