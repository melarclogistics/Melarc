-- S1.39g, Run K (28 November 2026; the Product Owner's approval of the design of the review of 27 November 2026, OB-S1-172, OB-S1-177, and the conditions he set): EVERY AFFECTED PAYER IS TOLD THEIR OWN NEW AMOUNT, IN THE
-- TRANSACTION OF THE DECISION.
--
-- Run I refused a decision that would change what the recipient pays (`NOTIFICATION_FAILED`, rule `recipient_notice_unavailable`) because the recipient had no channel. This migration gives the payers one, for the two facts
-- that move a payer's own portion of a price in force (an approved repricing and an approved payer correction):
--
--   * `melarc.decide_order_terms_change` and `melarc.decide_payer_correction`, restated from their last definitions (0129), write, in the same transaction as the decision, one envelope for each payer whose OWN portion
--     changed (the sender's, the recipient's), and none for a payer whose portion did not move: a route that keeps every share needs no price notice, and an increase, a decrease and a change to zero are told alike.
--   * **The decision and its notices are one transaction, and a required notice that cannot be recorded refuses the decision** (`NOTIFICATION_FAILED`, rules `notice_not_recorded` and `recipient_no_number`): a recipient whose
--     portion would change and whose number is not one a text can go to cannot be told, and the envelope that cannot be written (any refusal of the outbox's guards) is the same refusal; nothing is changed.
--   * An envelope carries the change, the order, its code and the payer's own new portion in whole pesewas (`amount_minor`), each held by the insert policy to the approved record, and nothing else: no number, no address, no
--     name. The envelope is readable by the lane alone. A retry of the decision under its key writes no second envelope and applies nothing twice.
--   * The lane reads what it needs for that one send through `melarc.notification_party_notice()`: the order's code, the payer's own new portion and, for the recipient, the number, for the order the leased envelope names and
--     for no other. A number is held in memory only.
--   * A change shows what became of its notices: `melarc.order_change_notices(ids)` answers, for the terms changes and payer corrections the caller may read, each envelope that tells a party and the state of each message
--     it made (queued, sent, delivered, suppressed, failed), never a destination, a text or a code. Delivered is told only for a message the notification system holds that evidence for.
--
-- The words of the messages are DRAFTS: the lane holds an unapproved wording back (`WORDING_NOT_APPROVED`), so until the Product Owner approves the very words the notice is written and its outcome is "held", which the
-- change says in plain words. Nothing here changes a price, a route or a state of an order.

-- The outbox's arms for the envelopes of a repricing, as the owner's own statement under the key of the checker of a repricing, for a change approved in this very transaction, for the order, the code and the portion the
-- approved record says, in the request and the hub the envelope names. The sender's arm replaces 0129's, which named no payload.
DROP POLICY "outbox_insert_order_repriced" ON "outbox";
--> statement-breakpoint
CREATE POLICY "outbox_insert_order_repriced" ON "outbox" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'pricing.reprice.approve'
      AND event_type = 'order.terms.repriced' AND aggregate_type = 'PICKUP_REQUEST' AND operation_id = 'decideOrderTermsChange'
      AND originating_principal_type = 'STAFF' AND originating_principal_id = melarc.current_principal_id() AND rider_id IS NULL
      AND EXISTS (SELECT 1 FROM "order_terms_change" c JOIN "order" o ON o.id = c.order_id JOIN "pickup_intake" i ON i.id = o.pickup_intake_id
                   WHERE c.state = 'APPROVED' AND c.kind = 'REPRICE' AND c.decided_at = pg_catalog.transaction_timestamp()
                     AND c.id::text = "outbox"."payload" ->> 'terms_change' AND o.id::text = "outbox"."payload" ->> 'order'
                     AND o.code = "outbox"."payload" ->> 'order_code'
                     AND c.proposed_terms #>> '{payer_allocation,sender_minor}' = "outbox"."payload" ->> 'amount_minor'
                     AND i.pickup_request_id = "outbox"."aggregate_id" AND i.responsible_hub_id = "outbox"."responsible_hub_id")
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "outbox_insert_order_recipient_repriced" ON "outbox" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'pricing.reprice.approve'
      AND event_type = 'order.terms.recipient_repriced' AND aggregate_type = 'PICKUP_REQUEST' AND operation_id = 'decideOrderTermsChange'
      AND originating_principal_type = 'STAFF' AND originating_principal_id = melarc.current_principal_id() AND rider_id IS NULL
      AND EXISTS (SELECT 1 FROM "order_terms_change" c JOIN "order" o ON o.id = c.order_id JOIN "pickup_intake" i ON i.id = o.pickup_intake_id
                   WHERE c.state = 'APPROVED' AND c.kind = 'REPRICE' AND c.decided_at = pg_catalog.transaction_timestamp()
                     AND c.id::text = "outbox"."payload" ->> 'terms_change' AND o.id::text = "outbox"."payload" ->> 'order'
                     AND o.code = "outbox"."payload" ->> 'order_code'
                     AND c.proposed_terms #>> '{payer_allocation,recipient_minor}' = "outbox"."payload" ->> 'amount_minor'
                     AND i.pickup_request_id = "outbox"."aggregate_id" AND i.responsible_hub_id = "outbox"."responsible_hub_id")
    ELSE false
  END
);
--> statement-breakpoint
-- The same two arms for an approved payer correction that moved a payer's portion.
CREATE POLICY "outbox_insert_order_payer_sender_changed" ON "outbox" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'pricing.correction.approve'
      AND event_type = 'order.payer.sender_changed' AND aggregate_type = 'PICKUP_REQUEST' AND operation_id = 'approvePayerCorrection'
      AND originating_principal_type = 'STAFF' AND originating_principal_id = melarc.current_principal_id() AND rider_id IS NULL
      AND EXISTS (SELECT 1 FROM "payer_correction" c JOIN "order" o ON o.id = c.order_id JOIN "pickup_intake" i ON i.id = o.pickup_intake_id
                   WHERE c.state = 'APPROVED' AND c.decided_at = pg_catalog.transaction_timestamp()
                     AND c.id::text = "outbox"."payload" ->> 'correction' AND o.id::text = "outbox"."payload" ->> 'order'
                     AND o.code = "outbox"."payload" ->> 'order_code'
                     AND c.resulting_allocation ->> 'sender_minor' = "outbox"."payload" ->> 'amount_minor'
                     AND i.pickup_request_id = "outbox"."aggregate_id" AND i.responsible_hub_id = "outbox"."responsible_hub_id")
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "outbox_insert_order_payer_recipient_changed" ON "outbox" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'pricing.correction.approve'
      AND event_type = 'order.payer.recipient_changed' AND aggregate_type = 'PICKUP_REQUEST' AND operation_id = 'approvePayerCorrection'
      AND originating_principal_type = 'STAFF' AND originating_principal_id = melarc.current_principal_id() AND rider_id IS NULL
      AND EXISTS (SELECT 1 FROM "payer_correction" c JOIN "order" o ON o.id = c.order_id JOIN "pickup_intake" i ON i.id = o.pickup_intake_id
                   WHERE c.state = 'APPROVED' AND c.decided_at = pg_catalog.transaction_timestamp()
                     AND c.id::text = "outbox"."payload" ->> 'correction' AND o.id::text = "outbox"."payload" ->> 'order'
                     AND o.code = "outbox"."payload" ->> 'order_code'
                     AND c.resulting_allocation ->> 'recipient_minor' = "outbox"."payload" ->> 'amount_minor'
                     AND i.pickup_request_id = "outbox"."aggregate_id" AND i.responsible_hub_id = "outbox"."responsible_hub_id")
    ELSE false
  END
);
--> statement-breakpoint
-- WHETHER A PAYER'S NOTICE CAN BE RECORDED, asked before a decision writes it: a recipient is told by a text, so a recipient whose number is not one a text can go to cannot be told, and a decision that would change the
-- recipient's portion is refused whole (`NOTIFICATION_FAILED`, rule `recipient_no_number`), nothing changed. The sender is told through the pickup request's own channel (a registered vendor's feed, a walk-in's number), which the
-- request holds from its creation.
CREATE FUNCTION melarc.require_recipient_number(p_order public."order") RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF coalesce(p_order.recipient ->> 'phone', '') !~ '^\+[1-9][0-9]{7,14}$' THEN
    RAISE EXCEPTION 'the recipient whose portion would change has no number a text can go to, so the notice that is part of the rule cannot be recorded' USING ERRCODE = '23514', DETAIL = 'reason=NOTIFICATION_FAILED', HINT = 'rule=recipient_no_number';
  END IF;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.require_recipient_number(public."order") OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.require_recipient_number(public."order") FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.require_recipient_number(public."order") TO melarc_api_runtime;
--> statement-breakpoint
-- THE DECISION OF A CHANGE OF TERMS, restated from its last definition (0129).
CREATE OR REPLACE FUNCTION melarc.decide_order_terms_change(p_change uuid, p_decision text, p_version integer, p_reviewed text, p_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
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
    END IF;
    IF new_recipient IS DISTINCT FROM (ord.payer_allocation ->> 'recipient_minor')::integer THEN
      INSERT INTO public.outbox (id, event_type, aggregate_type, aggregate_id, responsible_hub_id, vendor_organization_id, originating_principal_type, originating_principal_id, operation_id, correlation_id, payload)
      SELECT pg_catalog.uuidv7(), 'order.terms.recipient_repriced', 'PICKUP_REQUEST', r.id, ord.responsible_hub_id, r.vendor_organization_id, 'STAFF', melarc.current_principal_id(), 'decideOrderTermsChange',
             pg_catalog.current_setting('melarc.correlation_id', true),
             pg_catalog.jsonb_build_object('terms_change', chg.id, 'order', ord.id, 'order_code', ord.code, 'amount_minor', new_recipient::text)
        FROM public.pickup_intake AS i JOIN public.pickup_request AS r ON r.id = i.pickup_request_id WHERE i.id = ord.pickup_intake_id;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'a notice that this decision needs could not be recorded, so nothing was changed' USING ERRCODE = '23514', DETAIL = 'reason=NOTIFICATION_FAILED', HINT = 'rule=notice_not_recorded';
  END;
  UPDATE public."order" SET terms_changes = ord.terms_changes + 1, payer_allocation = chg.proposed_terms -> 'payer_allocation', commercial_state = chg.proposed_terms ->> 'commercial_state' WHERE id = ord.id;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.decide_order_terms_change(uuid, text, integer, text, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.decide_order_terms_change(uuid, text, integer, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.decide_order_terms_change(uuid, text, integer, text, text) TO melarc_api_runtime;
--> statement-breakpoint
-- THE DECISION OF A PAYER CORRECTION, restated from its last definition (0129): an approval that moves a payer's portion writes that payer's envelope in the same transaction, and nothing else about it changes.
CREATE OR REPLACE FUNCTION melarc.decide_payer_correction(p_correction uuid, p_decision text, p_version integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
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
    END IF;
    IF (price - sender) IS DISTINCT FROM (ord.payer_allocation ->> 'recipient_minor')::integer THEN
      INSERT INTO public.outbox (id, event_type, aggregate_type, aggregate_id, responsible_hub_id, vendor_organization_id, originating_principal_type, originating_principal_id, operation_id, correlation_id, payload)
      SELECT pg_catalog.uuidv7(), 'order.payer.recipient_changed', 'PICKUP_REQUEST', r.id, ord.responsible_hub_id, r.vendor_organization_id, 'STAFF', melarc.current_principal_id(), 'approvePayerCorrection',
             pg_catalog.current_setting('melarc.correlation_id', true),
             pg_catalog.jsonb_build_object('correction', corr.id, 'order', ord.id, 'order_code', ord.code, 'amount_minor', (price - sender)::text)
        FROM public.pickup_intake AS i JOIN public.pickup_request AS r ON r.id = i.pickup_request_id WHERE i.id = ord.pickup_intake_id;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'a notice that this decision needs could not be recorded, so nothing was changed' USING ERRCODE = '23514', DETAIL = 'reason=NOTIFICATION_FAILED', HINT = 'rule=notice_not_recorded';
  END;
  UPDATE public."order" SET payer_allocation = allocation, commercial_state = outcome WHERE id = ord.id;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.decide_payer_correction(uuid, text, integer) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.decide_payer_correction(uuid, text, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.decide_payer_correction(uuid, text, integer) TO melarc_api_runtime;
--> statement-breakpoint
-- THE ORDER THE LANE MAY READ for one send: the order the leased envelope of a payer's notice names, and only as the owner under the lane's capability. It is asked of a function that is run only for the lane (never inlined,
-- so that the policy names no table the runtime login cannot read: a policy that did failed every read of an order with 42501). The policy of the insert holds the order to the request and the hub of the envelope.
CREATE FUNCTION melarc.outbox_recipient_order() RETURNS uuid LANGUAGE plpgsql STABLE AS $$
DECLARE
  found_order uuid;
BEGIN
  SELECT nullif(x.payload ->> 'order', '')::uuid INTO found_order
    FROM public.outbox AS x
   WHERE x.id = melarc.outbox_id()
     AND x.event_type IN ('order.terms.repriced', 'order.terms.recipient_repriced', 'order.payer.sender_changed', 'order.payer.recipient_changed');
  RETURN found_order;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.outbox_recipient_order() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.outbox_recipient_order() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.outbox_recipient_order() TO melarc_api_runtime, melarc_worker_runtime, melarc_provisioning;
--> statement-breakpoint
CREATE POLICY "order_recipient_notice_read" ON "order" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'notification' AND current_user = 'melarc_owner' AND "order"."id" = melarc.outbox_recipient_order()
    ELSE false
  END
);
--> statement-breakpoint
-- WHAT A PAYER'S NOTICE IS MADE FROM: the code of the order and the payer's own new portion in whole pesewas, for the order the leased envelope names, and, for the recipient's envelopes only, the number the text goes to
-- (E.164). Nothing for an envelope of another event, for a worker that is not the notification lane, for an order that is not the one named, or for a portion that is not a whole number. The lane holds a number in memory only.
CREATE FUNCTION melarc.notification_party_notice() RETURNS TABLE (phone text, order_code text, amount_minor bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE
  envelope jsonb;
  event text;
  found_phone text;
BEGIN
  IF melarc.principal_type() <> 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'notification' THEN
    RAISE EXCEPTION 'the amount and the number of a payer''s notice are read by the notification lane, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF melarc.outbox_id() IS NULL OR melarc.outbox_aggregate_id() IS NULL THEN
    RAISE EXCEPTION 'the notice is made for the envelope the lane is working on' USING ERRCODE = '42501';
  END IF;
  SELECT x.payload, x.event_type INTO envelope, event FROM public.outbox AS x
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
    SELECT o.recipient ->> 'phone' INTO found_phone FROM public."order" AS o;
  END IF;
  RETURN QUERY SELECT found_phone, o.code, (envelope ->> 'amount_minor')::bigint FROM public."order" AS o;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.notification_party_notice() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.notification_party_notice() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.notification_party_notice() TO melarc_worker_cap_notification;
--> statement-breakpoint
-- WHAT BECAME OF THE NOTICES OF A CHANGE: for the changes of terms and the payer corrections the caller may read (the statements that find them run as the caller's own staff context, so a change of another hub is not found),
-- each envelope that tells a party and the state of each message it made, as the system for the one statement that reads them. A destination, a text and a code are not columns of the answer. An envelope the lane has not
-- relayed yet has no message: the row says so with an empty audience. The context is put back before the function returns.
CREATE FUNCTION melarc.order_change_notices(p_change_ids uuid[])
RETURNS TABLE (change_id uuid, event_type text, relay_state text, audience text, state text, suppression_reason text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  visible uuid[];
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('pricing.correction.create', 'pricing.correction.approve', 'hub.intake.itemize', 'pricing.reprice.request', 'pricing.reprice.approve') THEN
    RAISE EXCEPTION 'the notices of a change are read by the officers who make and decide corrections, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF p_change_ids IS NULL OR pg_catalog.cardinality(p_change_ids) > 1000 THEN
    RAISE EXCEPTION 'the notices are asked for at most a thousand changes at a time' USING ERRCODE = '22023';
  END IF;
  SELECT coalesce(pg_catalog.array_agg(seen.id), ARRAY[]::uuid[]) INTO visible FROM (
    SELECT c.id FROM public.order_terms_change AS c WHERE c.id = ANY (p_change_ids)
    UNION
    SELECT c.id FROM public.payer_correction AS c WHERE c.id = ANY (p_change_ids)
  ) AS seen;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'notification', true);
  RETURN QUERY
    SELECT coalesce(x.payload ->> 'terms_change', x.payload ->> 'correction')::uuid, x.event_type, x.relay_state, n.audience, n.state, n.suppression_reason
      FROM public.outbox AS x
      LEFT JOIN public.notification AS n ON n.outbox_id = x.id
     WHERE x.event_type IN ('order.terms.repriced', 'order.terms.recipient_repriced', 'order.payer.sender_changed', 'order.payer.recipient_changed')
       AND coalesce(x.payload ->> 'terms_change', x.payload ->> 'correction')::uuid = ANY (visible)
     ORDER BY x.created_at, x.id, n.audience;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.order_change_notices(uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.order_change_notices(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.order_change_notices(uuid[]) TO melarc_api_runtime;
