-- STAGE 7, THE FINAL REVIEW OF 28 NOVEMBER 2026, FINDING 5: A TARIFF CAN MOVE BETWEEN THE SERVICE'S CHECK AND THE APPROVAL'S LOCKS. Hand-written: no table changes.
--
-- Run J made an approval judged on the rates and zones in force now (`terms_changed`, `configuration_moved`). The service read the configuration, compared it with the one in force, and only then called
-- `melarc.decide_order_terms_change`, which takes the change's lock and then the order's: a rate, a zone or an alias that moved while the approval waited for those locks (they are the order's own, not the configuration's, so a
-- configuration change never waits for them and never changes the order's version) was not seen, and the decision recorded terms that were no longer the rules'. The function now takes the fingerprint the service checked on
-- (`p_configuration`, from the configuration the route and the price were calculated on) and compares it, AFTER both locks, with `melarc.hub_configuration_fingerprint(hub, instant)`, the version in force of each hub setting, the
-- zones, the aliases and the company-wide rules, taken on the instant of that statement. A difference is `STATE_CONFLICT` with the rule `configuration_moved` and nothing is written; the officer asks again and the checker reviews the new
-- terms. The frozen price is never touched, and a decision with no fingerprint (a second writer) is held by the digest of the terms as before. The function is restated from 0134 and nothing else of it changes.

DROP FUNCTION melarc.decide_order_terms_change(uuid, text, integer, text, text);
--> statement-breakpoint
CREATE FUNCTION melarc.decide_order_terms_change(p_change uuid, p_decision text, p_version integer, p_reviewed text, p_note text, p_configuration text DEFAULT NULL) RETURNS void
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
  -- THE CONFIGURATION THE TERMS WERE CHECKED ON IS THE ONE IN FORCE WHEN THE APPROVAL HOLDS ITS LOCKS. The service compared the rates, the zones and the aliases it had read with the ones in force, and then waited for the change's lock and the order's:
  -- a rate or a zone that moved in that wait is told here, after both locks, on the instant of this statement, and nothing is written. A caller that gives no fingerprint (a second writer) is held by the digest of the terms alone.
  IF p_configuration IS NOT NULL AND p_configuration IS DISTINCT FROM melarc.hub_configuration_fingerprint(chg.responsible_hub_id, pg_catalog.clock_timestamp()) THEN
    RAISE EXCEPTION 'the rates or the zones changed while this was being decided: ask again, so that the new terms are reviewed' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=configuration_moved';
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
ALTER FUNCTION melarc.decide_order_terms_change(uuid, text, integer, text, text, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.decide_order_terms_change(uuid, text, integer, text, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.decide_order_terms_change(uuid, text, integer, text, text, text) TO melarc_api_runtime;
