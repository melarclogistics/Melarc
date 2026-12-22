-- A CHANGE THAT A CALL GOVERNS STAYS GOVERNED WHEN ITS REQUEST IS CLOSED (SLICE-002, Batch 14's repairs, part A). The checker's approval of a price that RISES asks melarc.change_consent_blocker (0252) whether the payer that pays
-- more has agreed. It counted a change as "behind a call" only while a request for the SAME PLACE waited for Ops (decision NULL), and before either check it returned nothing for a change that was not: so a request Ops declined, or a
-- place typed with other punctuation, turned a pending change into a free-standing correction that raised the recipient's share or the Vendor's with nothing agreed (reproduced through the routes first, consent-declined-request
-- .db.test.ts: a recipient's share of GH₵35 became GH₵80 after the request was declined; place-agreement.db.test.ts had even expected it).
--   * THE LINK: order_terms_change.governing_request_id is the request for a place that waited for Ops when the change was asked, written by the guard (below) from melarc.live_location_request for every writer. The blocker takes it as p_governed, so
--     answering, declining or replacing that request never frees the change; a new call at the place, with the recipient's agreement to this amount, day and place, still lets it be approved, and the checker may still reject it (a rejection
--     writes nothing to the order). A change asked while no request waited, with no day, is an officer's own correction and is as it was (S1.39g; the rule for it is the owner's to decide).
--   * THE PLACE KEY: melarc.place_key is the one deterministic way of telling two addresses apart (capitals and spaces are not a different place); the blocker uses it for the agreement, and the settlement of an approved change uses it too (the next migration).
--   * A change is behind a call because a request waits for the order, not because its text equals the request's: an address typo or other punctuation keeps the payer's check, and the agreement (for another text) is then missing.
-- The old eight-argument function is dropped and the nine-argument one has the ninth by default, so a caller of eight is as it was. Restated from the LAST definitions: the guard from 0222, the blocker from 0252 and the facts from 0256.
ALTER TABLE "order_terms_change" ADD COLUMN "governing_request_id" uuid;
--> statement-breakpoint
-- THE ONE WAY OF TELLING TWO ADDRESSES APART: without capitals and with the spaces collapsed. What a person typed is kept as typed (history); only the comparison is deterministic. Different punctuation or different words are a different place.
CREATE FUNCTION melarc.place_key(p_address text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT pg_catalog.lower(pg_catalog.regexp_replace(pg_catalog.btrim(coalesce(p_address, '')), '\s+', ' ', 'g'))
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.place_key(text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.place_key(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.place_key(text) TO melarc_owner;
--> statement-breakpoint
-- THE REQUEST FOR A PLACE THAT WAITS FOR OPS, if the order has one (the newest): the one read of "a call is behind the order" the guard makes when a change is asked. Read as the system, under the capability that reads the
-- delivery plan, as the blocker reads it; it writes nothing and tells nothing but an identifier.
CREATE FUNCTION melarc.live_location_request(p_order uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  waiting uuid;
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT r.id INTO waiting FROM public.location_change_request AS r WHERE r.order_id = p_order AND r.decision IS NULL ORDER BY r.recorded_at DESC, r.id DESC LIMIT 1;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN waiting;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.live_location_request(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.live_location_request(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.live_location_request(uuid) TO melarc_owner;
--> statement-breakpoint
DROP FUNCTION melarc.change_consent_blocker(uuid, date, jsonb, bigint, bigint, bigint, bigint, jsonb);
--> statement-breakpoint
CREATE FUNCTION melarc.change_consent_blocker(p_order uuid, p_day date, p_location jsonb, p_sender_before bigint, p_sender_after bigint, p_recipient_before bigint, p_recipient_after bigint, p_consent jsonb, p_governed boolean DEFAULT false)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  -- The place the change goes to, as a place is told apart (melarc.place_key): its address, without capitals and with its spaces collapsed. The same key settles the request the change answers.
  asked_place text := melarc.place_key(p_location ->> 'address');
  in_force public.recipient_contact_version%ROWTYPE;
  linked boolean;
  agreed boolean;
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  -- The facts in force: the latest version of the order's recipient facts, whose place and day are the place and the day a change that names neither leaves the order on.
  SELECT v.* INTO in_force FROM public.recipient_contact_version AS v WHERE v.order_id = p_order ORDER BY v.generation DESC LIMIT 1;
  -- WHAT A CALL GOVERNS (Batch 14's repairs): a change is behind a call when the change was asked while a request for a place waited for Ops (p_governed: written once, by the guard, and kept whatever Ops answered), when it moves the day, or
  -- when a request waits now. It is never behind a call because its text equals the request's: an address typed another way, a typo or other punctuation does not take the payer's check away. A change that none of these governs
  -- is an officer's own correction, which the rules of S1.39g leave as they were.
  linked := p_governed OR p_day IS NOT NULL OR EXISTS (SELECT 1 FROM public.location_change_request AS r WHERE r.order_id = p_order AND r.decision IS NULL);
  -- THE RECIPIENT'S OWN AGREEMENT, to this change: spoken by the recipient (a designated receiver directs a place and agrees to no amount, so what a receiver said never raises what the recipient pays, whatever amount is
  -- stored beside it; the receiver the recipient named on the same call is the recipient's word about who may receive, and no condition of the agreement), for exactly this amount, the day this change leaves the order on (the day it
  -- moves to, or the day in force for a change of place), the place it goes to (or the place in force), made about the facts now in force, not declined with its request, and not used by an applied version already.
  agreed := EXISTS (
    SELECT 1
      FROM public.recipient_agreement AS g
     WHERE g.order_id = p_order
       AND g.agreed_by = 'RECIPIENT'
       AND g.recipient_amount_minor = p_recipient_after
       AND g.service_date = coalesce(p_day, in_force.committed_date)
       AND melarc.place_key(g.destination ->> 'address') = CASE WHEN asked_place <> '' THEN asked_place ELSE melarc.place_key(in_force.destination ->> 'address') END
       AND g.applied_version_id IS NULL
       AND g.base_version_id IS NOT DISTINCT FROM in_force.id
       AND NOT EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS x JOIN public.location_change_request AS q ON q.id = x.location_change_request_id
                        WHERE x.id = g.attempt_id AND q.decision = 'DECLINED'));
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF NOT linked THEN
    RETURN NULL;
  END IF;
  IF coalesce(p_sender_after, 0) > coalesce(p_sender_before, 0)
     AND (p_consent IS NULL OR pg_catalog.jsonb_typeof(p_consent) <> 'object' OR coalesce(pg_catalog.btrim(p_consent ->> 'given_by'), '') = ''
          OR coalesce(p_consent ->> 'channel', '') NOT IN ('PORTAL', 'PHONE', 'WHATSAPP', 'SMS')) THEN
    RETURN 'vendor_consent_required';
  END IF;
  IF coalesce(p_recipient_after, 0) > coalesce(p_recipient_before, 0) AND NOT agreed THEN
    RETURN 'recipient_agreement_required';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.change_consent_blocker(uuid, date, jsonb, bigint, bigint, bigint, bigint, jsonb, boolean) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.change_consent_blocker(uuid, date, jsonb, bigint, bigint, bigint, bigint, jsonb, boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.change_consent_blocker(uuid, date, jsonb, bigint, bigint, bigint, bigint, jsonb, boolean) TO melarc_owner;
--> statement-breakpoint
-- THE GUARD OF A CHANGE OF TERMS, restated from 0222 (its last definition): it writes the request that waited and hands it to the blocker.
CREATE OR REPLACE FUNCTION melarc.order_terms_change_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  blocker text;
  act_key text := coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '');
  ord public."order"%ROWTYPE;
  previous_area text;
  proposed_area text;
  expected jsonb;
  address text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a change of the terms of an order is never removed' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.kind NOT IN ('ROUTE_ONLY', 'REPRICE') OR act_key <> (CASE NEW.kind WHEN 'ROUTE_ONLY' THEN 'hub.intake.itemize' ELSE 'pricing.reprice.request' END) THEN
      RAISE EXCEPTION 'a change of the terms of an order is requested by the officer who holds the key of its kind' USING ERRCODE = '23514';
    END IF;
    SELECT * INTO ord FROM public."order" AS o WHERE o.id = NEW.order_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'a change of terms is for an order of the officer''s hubs' USING ERRCODE = '23514';
    END IF;
    IF ord.locked_at IS NULL THEN
      RAISE EXCEPTION 'a change of terms is for an order whose price is frozen: before it, the order is amended' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_not_frozen';
    END IF;
    IF ord.commercial_state NOT IN ('NO_VENDOR_CHARGE', 'PAYMENT_REQUIRED') THEN
      RAISE EXCEPTION 'a change of terms is for an order that has not been paid for, reserved or reversed' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_not_correctable';
    END IF;
    IF ord.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') THEN
      RAISE EXCEPTION 'a change of terms is for an order that has not been dispatched' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_dispatched';
    END IF;
    IF ord.lane <> 'DOORSTEP' THEN
      RAISE EXCEPTION 'a change of where an order goes by its address is for an order delivered to the door' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=lane_not_supported';
    END IF;
    IF NEW.state <> 'REQUESTED' OR NEW.decided_by IS NOT NULL OR NEW.decided_at IS NOT NULL OR NEW.sequence IS NOT NULL THEN
      RAISE EXCEPTION 'a change of terms begins as a request' USING ERRCODE = '23514';
    END IF;
    IF NEW.requested_by IS DISTINCT FROM melarc.current_principal_id() THEN
      RAISE EXCEPTION 'a change of terms is requested in the name of the officer who asks' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM public.order_terms_change AS c WHERE c.order_id = NEW.order_id AND c.state = 'REQUESTED')
       OR EXISTS (SELECT 1 FROM public.payer_correction AS c WHERE c.order_id = NEW.order_id AND c.state = 'REQUESTED') THEN
      RAISE EXCEPTION 'an order has one open correction at a time' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=correction_open';
    END IF;
    IF NEW.order_version IS DISTINCT FROM ord.version THEN
      RAISE EXCEPTION 'the order has changed since it was read' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=stale';
    END IF;
    IF pg_catalog.jsonb_typeof(NEW.proposed_location) IS DISTINCT FROM 'object'
       OR (NEW.proposed_location - 'address' - 'landmark') <> '{}'::jsonb
       OR pg_catalog.jsonb_typeof(NEW.proposed_location -> 'address') IS DISTINCT FROM 'string'
       OR pg_catalog.btrim(NEW.proposed_location ->> 'address') = '' THEN
      RAISE EXCEPTION 'the address of a route is a text, with its landmark if there is one' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=address';
    END IF;
    -- What was in force, as the database finds it: the request cannot say what the order was.
    NEW.previous_terms := melarc.order_terms_in_force(NEW.order_id) || pg_catalog.jsonb_build_object('payer_allocation', ord.payer_allocation, 'commercial_state', ord.commercial_state);
    expected := melarc.order_terms_proposed(NEW.order_id, NEW.proposed_terms -> 'destination_zone_snapshot', NEW.proposed_terms -> 'price_components_snapshot');
    IF NEW.proposed_terms IS DISTINCT FROM expected THEN
      RAISE EXCEPTION 'the proposed terms are what the rules give for the route and the price: the price in force and the arrangement in force decide the debit or credit and the portions' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=terms_inconsistent';
    END IF;
    IF NEW.new_committed_date IS NOT NULL THEN
      IF NEW.kind <> 'REPRICE' OR coalesce((NEW.proposed_terms ->> 'price_delta_minor')::integer, 0) = 0 THEN
        RAISE EXCEPTION 'a change of the day that keeps the price is a revision of the promise, not a change of terms' USING ERRCODE = '23514', DETAIL = 'reason=NO_PRICING_CHANGE', HINT = 'rule=no_pricing_change';
      END IF;
    ELSIF NEW.proposed_location IS NOT DISTINCT FROM (NEW.previous_terms -> 'location') THEN
      RAISE EXCEPTION 'a change of terms changes where the order goes' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=no_change';
    END IF;
    -- THE CLASSIFICATION, held for every writer: the same service area and the same commercial mode keep the price (a route only); another service area or another commercial mode is a repricing.
    previous_area := coalesce(NEW.previous_terms -> 'destination_zone_snapshot' ->> 'service_area', '');
    proposed_area := coalesce(NEW.proposed_terms -> 'destination_zone_snapshot' ->> 'service_area', '');
    IF NEW.kind = 'ROUTE_ONLY' THEN
      IF previous_area <> proposed_area OR (NEW.proposed_terms ->> 'commercial_mode') IS DISTINCT FROM (NEW.previous_terms ->> 'commercial_mode')
         OR (NEW.proposed_terms ->> 'price_delta_minor')::integer <> 0
         OR (NEW.proposed_terms #>> '{payer_allocation,sender_minor}')::integer IS DISTINCT FROM (ord.payer_allocation ->> 'sender_minor')::integer
         OR (NEW.proposed_terms #>> '{payer_allocation,recipient_minor}')::integer IS DISTINCT FROM (ord.payer_allocation ->> 'recipient_minor')::integer
         OR (NEW.proposed_terms ->> 'commercial_state') IS DISTINCT FROM ord.commercial_state THEN
        RAISE EXCEPTION 'a route that keeps the service area, the commercial mode and the price is requested as a route; anything else is a repricing' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=kind_mismatch';
      END IF;
    ELSIF NEW.new_committed_date IS NULL AND previous_area = proposed_area AND (NEW.proposed_terms ->> 'commercial_mode') IS NOT DISTINCT FROM (NEW.previous_terms ->> 'commercial_mode') THEN
      RAISE EXCEPTION 'a change that neither crosses a service area nor changes the commercial mode moves no money and is not a repricing' USING ERRCODE = '23514', DETAIL = 'reason=NO_PRICING_CHANGE', HINT = 'rule=no_pricing_change';
    END IF;
    NEW.responsible_hub_id := ord.responsible_hub_id;
    NEW.vendor_organization_id := ord.vendor_organization_id;
    -- THE REQUEST THAT WAITED when this change was asked (Batch 14's repairs): the order's request for a place that Ops had not answered, remembered, so that answering it later never frees the change. The guard writes it for
    -- every writer, whatever a writer gave.
    NEW.governing_request_id := melarc.live_location_request(NEW.order_id);
    NEW.terms_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.jsonb_build_object(
      'order_id', NEW.order_id, 'order_version', NEW.order_version, 'kind', NEW.kind, 'location', NEW.proposed_location, 'new_date', NEW.new_committed_date,
      'previous', NEW.previous_terms, 'proposed', NEW.proposed_terms)::text, 'UTF8')), 'hex');
    NEW.created_at := pg_catalog.clock_timestamp();
    NEW.version := 1;
    RETURN NEW;
  END IF;
  -- A decision: from REQUESTED to APPROVED or REJECTED, by the checker of its kind, once; nothing else of the row moves but what a decision writes.
  IF OLD.state <> 'REQUESTED' THEN
    RAISE EXCEPTION 'a decided change of terms is kept as it was' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_decided';
  END IF;
  IF NEW.state NOT IN ('APPROVED', 'REJECTED') OR act_key <> (CASE OLD.kind WHEN 'ROUTE_ONLY' THEN 'pricing.correction.approve' ELSE 'pricing.reprice.approve' END) THEN
    RAISE EXCEPTION 'a change of terms is decided by the officer who holds the key of the checker of its kind' USING ERRCODE = '23514';
  END IF;
  IF (pg_catalog.to_jsonb(NEW) - 'state' - 'decided_by' - 'decided_at' - 'resulting_allocation' - 'resulting_commercial_state' - 'sequence' - 'decision_note' - 'vendor_consent' - 'version')
     IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'state' - 'decided_by' - 'decided_at' - 'resulting_allocation' - 'resulting_commercial_state' - 'sequence' - 'decision_note' - 'vendor_consent' - 'version') THEN
    RAISE EXCEPTION 'a decision changes the state, the decider, the moment and what it wrote, and nothing else' USING ERRCODE = '23514';
  END IF;
  IF NEW.decided_by IS DISTINCT FROM melarc.current_principal_id() THEN
    RAISE EXCEPTION 'a change of terms is decided in the name of the officer who decides' USING ERRCODE = '23514';
  END IF;
  IF NEW.decided_by = OLD.requested_by AND NOT melarc.staff_holds_at_tier_p(NEW.decided_by, (CASE OLD.kind WHEN 'ROUTE_ONLY' THEN 'pricing.correction.approve' ELSE 'pricing.reprice.approve' END)) THEN
    RAISE EXCEPTION 'the approver of a change of terms is not its requester, unless a Platform Admin' USING ERRCODE = '23514', DETAIL = 'reason=SELF_APPROVAL_FORBIDDEN', HINT = 'rule=self_approval';
  END IF;
  IF NEW.state = 'APPROVED' THEN
    SELECT * INTO ord FROM public."order" AS o WHERE o.id = OLD.order_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'a change of terms is for an order of the officer''s hubs' USING ERRCODE = '23514';
    END IF;
    IF ord.version <> OLD.order_version THEN
      RAISE EXCEPTION 'the order has changed since the change was requested' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=stale';
    END IF;
    IF ord.commercial_state NOT IN ('NO_VENDOR_CHARGE', 'PAYMENT_REQUIRED') OR ord.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') THEN
      RAISE EXCEPTION 'a change of terms is decided while the order has not been paid for, reserved, dispatched or reversed' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_not_correctable';
    END IF;
    -- THE TERMS REVIEWED are the terms the database would propose now, the arrangement and the price in force included: a payer or a price that moved since the request makes the request another one.
    IF melarc.order_terms_proposed(OLD.order_id, OLD.proposed_terms -> 'destination_zone_snapshot', OLD.proposed_terms -> 'price_components_snapshot') IS DISTINCT FROM OLD.proposed_terms THEN
      RAISE EXCEPTION 'the terms in force are no longer the terms that were reviewed' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=terms_changed';
    END IF;
    -- THE CONSENT AND THE AGREEMENT a rise needs, for a change of the day or of the place a call asked for (Batch 5), and for a change that was asked while a request for a place waited, whatever became of that request (Batch 14).
    IF OLD.kind = 'REPRICE' THEN
      blocker := melarc.change_consent_blocker(OLD.order_id, OLD.new_committed_date, OLD.proposed_location,
        (ord.payer_allocation ->> 'sender_minor')::bigint, (NEW.resulting_allocation ->> 'sender_minor')::bigint,
        (ord.payer_allocation ->> 'recipient_minor')::bigint, (NEW.resulting_allocation ->> 'recipient_minor')::bigint, NEW.vendor_consent,
        OLD.governing_request_id IS NOT NULL);
      IF blocker IS NOT NULL THEN
        RAISE EXCEPTION 'a portion that grows is agreed by the one that pays it first' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=' || blocker;
      END IF;
    END IF;
    IF NEW.sequence IS DISTINCT FROM ord.terms_changes + 1 THEN
      RAISE EXCEPTION 'an approved change takes the next place among the approved changes of its order' USING ERRCODE = '23514';
    END IF;
    IF OLD.kind = 'ROUTE_ONLY' THEN
      IF NEW.resulting_allocation IS DISTINCT FROM ord.payer_allocation OR NEW.resulting_commercial_state IS DISTINCT FROM ord.commercial_state THEN
        RAISE EXCEPTION 'a route that keeps the price leaves the portions and the commercial state as they are' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW.resulting_allocation IS DISTINCT FROM (OLD.proposed_terms -> 'payer_allocation') OR NEW.resulting_commercial_state IS DISTINCT FROM (OLD.proposed_terms ->> 'commercial_state') THEN
      RAISE EXCEPTION 'a repricing writes the portions and the commercial state the proposed terms gave' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.sequence IS NOT NULL OR NEW.resulting_allocation IS NOT NULL OR NEW.resulting_commercial_state IS NOT NULL THEN
    RAISE EXCEPTION 'a rejection writes nothing to the order' USING ERRCODE = '23514';
  END IF;
  NEW.decided_at := pg_catalog.transaction_timestamp();
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- THE FACTS OF THE DECISION, restated from 0256: the same link and the same blocker, so that what the checker is told is what the approval will do.
CREATE OR REPLACE FUNCTION melarc.terms_change_decision_facts(p_change uuid)
RETURNS TABLE (out_original_promise date, out_last_new_day date, out_draft_code text, out_draft_day date, out_draft_state text, out_agreement text, out_agreed_by text, out_agreed_amount_minor bigint, out_agreed_day date)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  chg public.order_terms_change%ROWTYPE;
  ord public."order"%ROWTYPE;
  original date;
  window_value jsonb;
  window_days integer;
  granted_at timestamptz;
  granted_relief boolean;
  granted_limit date;
  limit_day date;
  stop_code text;
  stop_day date;
  stop_state text;
  before_amount bigint;
  after_amount bigint;
  blocker text;
  cand_by text;
  cand_amount bigint;
  cand_day date;
  declined boolean;
  linked boolean;
  verdict text;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('pricing.correction.create', 'pricing.correction.approve', 'hub.intake.itemize', 'pricing.reprice.request', 'pricing.reprice.approve') THEN
    RAISE EXCEPTION 'the facts of a decision are read by the officers who make and decide changes of terms' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT c.* INTO chg FROM public.order_terms_change AS c WHERE c.id = p_change;
  IF NOT FOUND OR chg.state <> 'REQUESTED' THEN
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    RETURN;
  END IF;
  SELECT o.* INTO ord FROM public."order" AS o WHERE o.id = chg.order_id;
  SELECT x.committed_date INTO original FROM public.delivery_commitment AS x WHERE x.order_id = chg.order_id AND x.sequence = 1;
  -- The last day a new day can be agreed, from the same two things the judgement of a new day reads: the hub's window (a setting of the configuration) and the limit fixed when the one extension was granted.
  PERFORM pg_catalog.set_config('melarc.task_capability', 'configuration', true);
  SELECT h.value INTO window_value FROM public.hub_setting AS h
   WHERE h.hub_id = ord.responsible_hub_id AND h.setting_key = 'delivery_reschedule_window_days' AND h.scope_ref = '' AND h.effective_from <= pg_catalog.clock_timestamp()
   ORDER BY h.effective_from DESC, h.version DESC LIMIT 1;
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  IF original IS NOT NULL AND window_value IS NOT NULL AND pg_catalog.jsonb_typeof(window_value) = 'number' AND (window_value #>> '{}') ~ '^[0-9]{1,3}$' THEN
    window_days := (window_value #>> '{}')::integer;
    IF window_days BETWEEN 1 AND 365 THEN
      limit_day := original + window_days;
      SELECT x.delivery_date_limit, x.date_relief, x.approved_at INTO granted_limit, granted_relief, granted_at FROM public.recipient_hold_extension AS x WHERE x.order_id = chg.order_id;
      IF granted_at IS NOT NULL AND coalesce(granted_relief, true) THEN
        IF granted_limit IS NULL THEN
          limit_day := NULL;
        ELSE
          limit_day := GREATEST(limit_day, granted_limit);
        END IF;
      END IF;
    END IF;
  END IF;
  SELECT r.code, r.service_date, r.state INTO stop_code, stop_day, stop_state
    FROM public.delivery_stop AS s JOIN public.delivery_run AS r ON r.id = s.delivery_run_id
   WHERE s.order_id = chg.order_id AND s.released_at IS NULL AND s.state <> 'SKIPPED' LIMIT 1;
  -- The recipient's agreement as the approval would find it now (only the recipient's part: the sender's share is left as it is, so that the sender's consent is never asked of this).
  before_amount := coalesce((ord.payer_allocation ->> 'recipient_minor')::bigint, 0);
  after_amount := coalesce((chg.proposed_terms #>> '{payer_allocation,recipient_minor}')::bigint, 0);
  IF chg.kind <> 'REPRICE' OR after_amount <= before_amount THEN
    verdict := 'NOT_NEEDED';
  ELSE
    blocker := melarc.change_consent_blocker(chg.order_id, chg.new_committed_date, chg.proposed_location, 0, 0, before_amount, after_amount, NULL, chg.governing_request_id IS NOT NULL);
    SELECT g.agreed_by, g.recipient_amount_minor, g.service_date INTO cand_by, cand_amount, cand_day FROM public.recipient_agreement AS g
     WHERE g.order_id = chg.order_id AND g.applied_version_id IS NULL ORDER BY g.recorded_at DESC, g.id DESC LIMIT 1;
    declined := EXISTS (SELECT 1 FROM public.location_change_request AS q
                         WHERE q.order_id = chg.order_id AND q.decision = 'DECLINED'
                           AND pg_catalog.lower(pg_catalog.regexp_replace(pg_catalog.btrim(coalesce(q.requested_location ->> 'address', '')), '\s+', ' ', 'g'))
                             = pg_catalog.lower(pg_catalog.regexp_replace(pg_catalog.btrim(coalesce(chg.proposed_location ->> 'address', '')), '\s+', ' ', 'g')));
    -- Whether a call or a day is behind the change, as the approval asks it (change_consent_blocker): a request that waited for Ops when the change was asked, whatever became of it, a day, or a request waiting now.
    linked := chg.governing_request_id IS NOT NULL OR chg.new_committed_date IS NOT NULL
              OR EXISTS (SELECT 1 FROM public.location_change_request AS r WHERE r.order_id = chg.order_id AND r.decision IS NULL);
    verdict := CASE WHEN declined THEN 'DECLINED'
                    WHEN NOT linked THEN 'NOT_ASKED'
                    WHEN blocker IS NULL THEN 'GIVEN'
                    WHEN cand_by = 'DESIGNATED_RECEIVER' THEN 'SPOKEN_BY_RECEIVER'
                    ELSE 'MISSING' END;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT original, limit_day, stop_code, stop_day, stop_state, verdict,
                      CASE WHEN verdict IN ('GIVEN', 'SPOKEN_BY_RECEIVER') THEN cand_by END,
                      CASE WHEN verdict IN ('GIVEN', 'SPOKEN_BY_RECEIVER') THEN cand_amount END,
                      CASE WHEN verdict IN ('GIVEN', 'SPOKEN_BY_RECEIVER') THEN cand_day END;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.terms_change_decision_facts(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.terms_change_decision_facts(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.terms_change_decision_facts(uuid) TO melarc_owner;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.terms_change_decision_facts(uuid) TO melarc_api_runtime;
