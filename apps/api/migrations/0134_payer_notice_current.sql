-- STAGE 7, THE FINAL REVIEW OF 28 NOVEMBER 2026, FINDING 3 AND THE ITEM "A REQUIRED NOTICE CAN INSERT ZERO ROWS". Hand-written: no table changes.
--
--   * A PAYER'S NOTICE IS SENT ONLY WHILE IT IS STILL TRUE. A text that waited in retry could say that an amount "is now" what it no longer is: the recipient owed GH 80, the text entered retry, the sender then took the whole
--     charge and a newer text said GH 0, and the older text could still be picked up. `melarc.notification_party_notice()` now also answers `still_current`: the payer's own portion of the order is, now, the amount the
--     envelope states, AND no envelope of the same payer's family (the sender's two events, or the recipient's two) was written for the order after this one, in the order the decisions were made (the order is locked by every
--     decision, so the time of the envelope and its identifier give their sequence). The lane asks at every attempt, so the retry of a text is judged again, and a notice that is no longer true is held back as
--     OVERTAKEN, which the change and the correction tell as the reason (`melarc.order_change_notices`). Both decisions stay in the audit record. The number is still the order's own now: a recipient corrected since is
--     written to at the number in force, when the amount is still the recipient's.
--   * A REQUIRED NOTICE IS ONE ROW OR THE DECISION IS REFUSED. The four inserts of a decision (`INSERT ... SELECT`) raised on a refusal and were caught, but an empty source inserts zero rows without an error. Each is now
--     followed by a count of the rows it wrote and refuses the decision (`NOTIFICATION_FAILED`, rule `notice_not_recorded`) unless it is exactly one. The two functions are restated from 0131 and change nothing else.

CREATE OR REPLACE FUNCTION melarc.decide_order_terms_change(p_change uuid, p_decision text, p_version integer, p_reviewed text, p_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  written integer;
  chg public.order_terms_change%ROWTYPE;
  ord public."order"%ROWTYPE;
  new_sender integer;
  new_recipient integer;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF' THEN
    RAISE EXCEPTION 'a change of terms is decided by the officer who holds the key of the checker of its kind' USING ERRCODE = '42501';
  END IF;
  IF p_decision NOT IN ('APPROVE', 'REJECT') THEN
    RAISE EXCEPTION 'a change of terms is approved or rejected' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO chg FROM public.order_terms_change AS c WHERE c.id = p_change FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'there is no such change in the officer''s hubs' USING ERRCODE = '42501';
  END IF;
  IF coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> (CASE chg.kind WHEN 'ROUTE_ONLY' THEN 'pricing.correction.approve' ELSE 'pricing.reprice.approve' END) THEN
    RAISE EXCEPTION 'a change of terms is decided by the officer who holds the key of the checker of its kind' USING ERRCODE = '42501';
  END IF;
  IF chg.version <> p_version THEN
    RAISE EXCEPTION 'the change has changed since it was read' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=stale';
  END IF;
  SELECT * INTO ord FROM public."order" AS o WHERE o.id = chg.order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'there is no such order in the officer''s hubs' USING ERRCODE = '42501';
  END IF;
  IF p_decision = 'REJECT' THEN
    UPDATE public.order_terms_change SET state = 'REJECTED', decided_by = melarc.current_principal_id(), decided_at = pg_catalog.transaction_timestamp(), decision_note = p_note WHERE id = p_change;
    RETURN;
  END IF;
  IF p_reviewed IS DISTINCT FROM chg.terms_digest THEN
    RAISE EXCEPTION 'the terms that were reviewed are not the terms of the change' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=terms_not_reviewed';
  END IF;
  new_sender := (chg.proposed_terms #>> '{payer_allocation,sender_minor}')::integer;
  new_recipient := (chg.proposed_terms #>> '{payer_allocation,recipient_minor}')::integer;
  -- A required notice that cannot be recorded refuses the decision before anything is written: a recipient whose own portion would change must be one a text can go to.
  IF chg.kind = 'REPRICE' AND new_recipient IS DISTINCT FROM (ord.payer_allocation ->> 'recipient_minor')::integer THEN
    PERFORM melarc.require_recipient_number(ord);
  END IF;
  UPDATE public.order_terms_change
     SET state = 'APPROVED', decided_by = melarc.current_principal_id(), decided_at = pg_catalog.transaction_timestamp(), decision_note = p_note,
         sequence = ord.terms_changes + 1,
         resulting_allocation = CASE chg.kind WHEN 'ROUTE_ONLY' THEN ord.payer_allocation ELSE chg.proposed_terms -> 'payer_allocation' END,
         resulting_commercial_state = CASE chg.kind WHEN 'ROUTE_ONLY' THEN ord.commercial_state ELSE chg.proposed_terms ->> 'commercial_state' END
   WHERE id = p_change;
  IF chg.kind = 'ROUTE_ONLY' THEN
    UPDATE public."order" SET terms_changes = ord.terms_changes + 1 WHERE id = ord.id;
    RETURN;
  END IF;
  -- THE NOTICES: each payer whose OWN portion changes is told their own new amount, in this transaction, and a payer whose portion does not move is told nothing. The sender (a registered vendor or a walk-in) is told by
  -- the first envelope, the recipient by the second. The lane reads the order's code, the amount and (for the recipient) the number for that one send; the words are drafts the lane holds back until they are approved, so the
  -- change shows the notice as held and never as sent. A provider that is down never undoes a decision: the notice is retried by the lane and its outcome is told on the change.
  BEGIN
    IF new_sender IS DISTINCT FROM (ord.payer_allocation ->> 'sender_minor')::integer THEN
      INSERT INTO public.outbox (id, event_type, aggregate_type, aggregate_id, responsible_hub_id, vendor_organization_id, originating_principal_type, originating_principal_id, operation_id, correlation_id, payload)
      SELECT pg_catalog.uuidv7(), 'order.terms.repriced', 'PICKUP_REQUEST', r.id, ord.responsible_hub_id, r.vendor_organization_id, 'STAFF', melarc.current_principal_id(), 'decideOrderTermsChange',
             pg_catalog.current_setting('melarc.correlation_id', true),
             pg_catalog.jsonb_build_object('terms_change', chg.id, 'order', ord.id, 'order_code', ord.code, 'amount_minor', new_sender::text)
        FROM public.pickup_intake AS i JOIN public.pickup_request AS r ON r.id = i.pickup_request_id WHERE i.id = ord.pickup_intake_id;
      GET DIAGNOSTICS written = ROW_COUNT;
      IF written <> 1 THEN RAISE EXCEPTION 'a payer whose portion moved is told by one envelope, and none was written'; END IF;
    END IF;
    IF new_recipient IS DISTINCT FROM (ord.payer_allocation ->> 'recipient_minor')::integer THEN
      INSERT INTO public.outbox (id, event_type, aggregate_type, aggregate_id, responsible_hub_id, vendor_organization_id, originating_principal_type, originating_principal_id, operation_id, correlation_id, payload)
      SELECT pg_catalog.uuidv7(), 'order.terms.recipient_repriced', 'PICKUP_REQUEST', r.id, ord.responsible_hub_id, r.vendor_organization_id, 'STAFF', melarc.current_principal_id(), 'decideOrderTermsChange',
             pg_catalog.current_setting('melarc.correlation_id', true),
             pg_catalog.jsonb_build_object('terms_change', chg.id, 'order', ord.id, 'order_code', ord.code, 'amount_minor', new_recipient::text)
        FROM public.pickup_intake AS i JOIN public.pickup_request AS r ON r.id = i.pickup_request_id WHERE i.id = ord.pickup_intake_id;
      GET DIAGNOSTICS written = ROW_COUNT;
      IF written <> 1 THEN RAISE EXCEPTION 'a payer whose portion moved is told by one envelope, and none was written'; END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'a notice that this decision needs could not be recorded, so nothing was changed' USING ERRCODE = '23514', DETAIL = 'reason=NOTIFICATION_FAILED', HINT = 'rule=notice_not_recorded';
  END;
  UPDATE public."order" SET terms_changes = ord.terms_changes + 1, payer_allocation = chg.proposed_terms -> 'payer_allocation', commercial_state = chg.proposed_terms ->> 'commercial_state' WHERE id = ord.id;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION melarc.decide_payer_correction(p_correction uuid, p_decision text, p_version integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  written integer;
  corr public.payer_correction%ROWTYPE;
  ord public."order"%ROWTYPE;
  sender integer;
  allocation jsonb;
  outcome text;
  price integer;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'pricing.correction.approve' THEN
    RAISE EXCEPTION 'a payer correction is decided by the officer who holds the key of the checker' USING ERRCODE = '42501';
  END IF;
  IF p_decision NOT IN ('APPROVE', 'REJECT') THEN
    RAISE EXCEPTION 'a payer correction is approved or rejected' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO corr FROM public.payer_correction AS c WHERE c.id = p_correction FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'there is no such correction in the officer''s hubs' USING ERRCODE = '42501';
  END IF;
  IF corr.version <> p_version THEN
    RAISE EXCEPTION 'the correction has changed since it was read' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=stale';
  END IF;
  SELECT * INTO ord FROM public."order" AS o WHERE o.id = corr.order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'there is no such order in the officer''s hubs' USING ERRCODE = '42501';
  END IF;
  IF p_decision = 'REJECT' THEN
    UPDATE public.payer_correction SET state = 'REJECTED', decided_by = melarc.current_principal_id(), decided_at = pg_catalog.transaction_timestamp() WHERE id = p_correction;
    RETURN;
  END IF;
  price := melarc.order_price_in_force(ord.id);
  sender := melarc.payer_portion(price, corr.proposed);
  IF sender IS NULL OR sender < 0 THEN
    RAISE EXCEPTION 'the proposed arrangement cannot be resolved into portions of the locked price' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=unresolvable';
  END IF;
  allocation := pg_catalog.jsonb_build_object('payer_intent', corr.proposed ->> 'payer_intent', 'split_basis', corr.proposed ->> 'split_basis', 'sender_minor', sender, 'recipient_minor', price - sender);
  outcome := CASE WHEN sender = 0 THEN 'NO_VENDOR_CHARGE' ELSE 'PAYMENT_REQUIRED' END;
  -- A required notice that cannot be recorded refuses the decision before anything is written.
  IF (price - sender) IS DISTINCT FROM (ord.payer_allocation ->> 'recipient_minor')::integer THEN
    PERFORM melarc.require_recipient_number(ord);
  END IF;
  UPDATE public.payer_correction
     SET state = 'APPROVED', decided_by = melarc.current_principal_id(), decided_at = pg_catalog.transaction_timestamp(),
         resulting_allocation = allocation, resulting_commercial_state = outcome
   WHERE id = p_correction;
  -- THE NOTICES (Run K): each payer whose own portion changed is told their own new amount, in this transaction, by the lane, for that one send; a payer whose portion did not move is told nothing.
  BEGIN
    IF sender IS DISTINCT FROM (ord.payer_allocation ->> 'sender_minor')::integer THEN
      INSERT INTO public.outbox (id, event_type, aggregate_type, aggregate_id, responsible_hub_id, vendor_organization_id, originating_principal_type, originating_principal_id, operation_id, correlation_id, payload)
      SELECT pg_catalog.uuidv7(), 'order.payer.sender_changed', 'PICKUP_REQUEST', r.id, ord.responsible_hub_id, r.vendor_organization_id, 'STAFF', melarc.current_principal_id(), 'approvePayerCorrection',
             pg_catalog.current_setting('melarc.correlation_id', true),
             pg_catalog.jsonb_build_object('correction', corr.id, 'order', ord.id, 'order_code', ord.code, 'amount_minor', sender::text)
        FROM public.pickup_intake AS i JOIN public.pickup_request AS r ON r.id = i.pickup_request_id WHERE i.id = ord.pickup_intake_id;
      GET DIAGNOSTICS written = ROW_COUNT;
      IF written <> 1 THEN RAISE EXCEPTION 'a payer whose portion moved is told by one envelope, and none was written'; END IF;
    END IF;
    IF (price - sender) IS DISTINCT FROM (ord.payer_allocation ->> 'recipient_minor')::integer THEN
      INSERT INTO public.outbox (id, event_type, aggregate_type, aggregate_id, responsible_hub_id, vendor_organization_id, originating_principal_type, originating_principal_id, operation_id, correlation_id, payload)
      SELECT pg_catalog.uuidv7(), 'order.payer.recipient_changed', 'PICKUP_REQUEST', r.id, ord.responsible_hub_id, r.vendor_organization_id, 'STAFF', melarc.current_principal_id(), 'approvePayerCorrection',
             pg_catalog.current_setting('melarc.correlation_id', true),
             pg_catalog.jsonb_build_object('correction', corr.id, 'order', ord.id, 'order_code', ord.code, 'amount_minor', (price - sender)::text)
        FROM public.pickup_intake AS i JOIN public.pickup_request AS r ON r.id = i.pickup_request_id WHERE i.id = ord.pickup_intake_id;
      GET DIAGNOSTICS written = ROW_COUNT;
      IF written <> 1 THEN RAISE EXCEPTION 'a payer whose portion moved is told by one envelope, and none was written'; END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'a notice that this decision needs could not be recorded, so nothing was changed' USING ERRCODE = '23514', DETAIL = 'reason=NOTIFICATION_FAILED', HINT = 'rule=notice_not_recorded';
  END;
  UPDATE public."order" SET payer_allocation = allocation, commercial_state = outcome WHERE id = ord.id;
END
$$;
--> statement-breakpoint
DROP FUNCTION melarc.notification_party_notice();
--> statement-breakpoint
CREATE FUNCTION melarc.notification_party_notice() RETURNS TABLE (phone text, order_code text, amount_minor bigint, still_current boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE
  envelope jsonb;
  event text;
  made_at timestamp with time zone;
  made_id uuid;
  found_phone text;
  family text[];
  portion_key text;
  current_portion bigint;
  later boolean;
BEGIN
  IF melarc.principal_type() <> 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'notification' THEN
    RAISE EXCEPTION 'the amount and the number of a payer''s notice are read by the notification lane, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF melarc.outbox_id() IS NULL OR melarc.outbox_aggregate_id() IS NULL THEN
    RAISE EXCEPTION 'the notice is made for the envelope the lane is working on' USING ERRCODE = '42501';
  END IF;
  SELECT x.payload, x.event_type, x.created_at, x.id INTO envelope, event, made_at, made_id FROM public.outbox AS x
   WHERE x.id = melarc.outbox_id()
     AND x.event_type IN ('order.terms.repriced', 'order.terms.recipient_repriced', 'order.payer.sender_changed', 'order.payer.recipient_changed');
  IF envelope IS NULL OR coalesce(envelope ->> 'amount_minor', '') !~ '^[0-9]{1,9}$' THEN
    RETURN;
  END IF;
  -- The policy shows the one order the envelope names: more than one row, or none, is no notice.
  IF (SELECT pg_catalog.count(*) FROM public."order" AS o) <> 1 THEN
    RETURN;
  END IF;
  IF event IN ('order.terms.recipient_repriced', 'order.payer.recipient_changed') THEN
    family := ARRAY['order.terms.recipient_repriced', 'order.payer.recipient_changed'];
    portion_key := 'recipient_minor';
    SELECT o.recipient ->> 'phone' INTO found_phone FROM public."order" AS o;
  ELSE
    family := ARRAY['order.terms.repriced', 'order.payer.sender_changed'];
    portion_key := 'sender_minor';
  END IF;
  SELECT (o.payer_allocation ->> portion_key)::bigint INTO current_portion FROM public."order" AS o;
  SELECT EXISTS (SELECT 1 FROM public.outbox AS y
                  WHERE y.event_type = ANY (family) AND y.aggregate_id = melarc.outbox_aggregate_id()
                    AND y.payload ->> 'order' = envelope ->> 'order'
                    AND (y.created_at, y.id) > (made_at, made_id)) INTO later;
  RETURN QUERY SELECT found_phone, o.code, (envelope ->> 'amount_minor')::bigint,
                      (current_portion IS NOT DISTINCT FROM (envelope ->> 'amount_minor')::bigint AND NOT later)
                 FROM public."order" AS o;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.notification_party_notice() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.notification_party_notice() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.notification_party_notice() TO melarc_worker_cap_notification;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.decide_order_terms_change(uuid, text, integer, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.decide_order_terms_change(uuid, text, integer, text, text) TO melarc_api_runtime;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.decide_payer_correction(uuid, text, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.decide_payer_correction(uuid, text, integer) TO melarc_api_runtime;
