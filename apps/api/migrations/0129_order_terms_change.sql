CREATE TABLE "order_terms_change" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"vendor_organization_id" uuid,
	"kind" text NOT NULL,
	"state" text DEFAULT 'REQUESTED' NOT NULL,
	"requested_by" uuid NOT NULL,
	"decided_by" uuid,
	"order_version" integer NOT NULL,
	"proposed_location" jsonb NOT NULL,
	"previous_terms" jsonb NOT NULL,
	"proposed_terms" jsonb NOT NULL,
	"terms_digest" text NOT NULL,
	"resulting_allocation" jsonb,
	"resulting_commercial_state" text,
	"sequence" integer,
	"note" text NOT NULL,
	"decision_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "order_terms_change_state_closed" CHECK ("order_terms_change"."state" IN ('REQUESTED', 'APPROVED', 'REJECTED')),
	CONSTRAINT "order_terms_change_kind_closed" CHECK ("order_terms_change"."kind" IN ('ROUTE_ONLY', 'REPRICE')),
	CONSTRAINT "order_terms_change_decision_facts" CHECK (("order_terms_change"."state" = 'REQUESTED' AND "order_terms_change"."decided_by" IS NULL AND "order_terms_change"."decided_at" IS NULL AND "order_terms_change"."sequence" IS NULL AND "order_terms_change"."resulting_allocation" IS NULL AND "order_terms_change"."resulting_commercial_state" IS NULL AND "order_terms_change"."decision_note" IS NULL)
       OR ("order_terms_change"."state" = 'APPROVED' AND "order_terms_change"."decided_by" IS NOT NULL AND "order_terms_change"."decided_at" IS NOT NULL AND "order_terms_change"."sequence" IS NOT NULL AND "order_terms_change"."resulting_allocation" IS NOT NULL AND "order_terms_change"."resulting_commercial_state" IS NOT NULL)
       OR ("order_terms_change"."state" = 'REJECTED' AND "order_terms_change"."decided_by" IS NOT NULL AND "order_terms_change"."decided_at" IS NOT NULL AND "order_terms_change"."sequence" IS NULL AND "order_terms_change"."resulting_allocation" IS NULL AND "order_terms_change"."resulting_commercial_state" IS NULL)),
	CONSTRAINT "order_terms_change_objects" CHECK (jsonb_typeof("order_terms_change"."proposed_location") = 'object' AND jsonb_typeof("order_terms_change"."previous_terms") = 'object' AND jsonb_typeof("order_terms_change"."proposed_terms") = 'object')
);
--> statement-breakpoint
ALTER TABLE "order" ADD COLUMN "terms_changes" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "order_terms_change" ADD CONSTRAINT "order_terms_change_order_fkey" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "order_terms_change_open_key" ON "order_terms_change" USING btree ("order_id") WHERE "order_terms_change"."state" = 'REQUESTED';--> statement-breakpoint
CREATE UNIQUE INDEX "order_terms_change_sequence_key" ON "order_terms_change" USING btree ("order_id","sequence") WHERE "order_terms_change"."sequence" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "order_terms_change_order_idx" ON "order_terms_change" USING btree ("order_id","created_at");--> statement-breakpoint
CREATE INDEX "order_terms_change_hub_idx" ON "order_terms_change" USING btree ("responsible_hub_id","state","created_at");--> statement-breakpoint
ALTER TABLE "order" ADD CONSTRAINT "order_terms_changes_nonnegative" CHECK ("order"."terms_changes" >= 0);
--> statement-breakpoint
-- S1.39g: THE CHECKER'S REQUEST FOR AN ADDRESS THAT MOVES THE ROUTE OR THE PRICE OF A CONFIRMED ORDER (the Product Owner's brief of 27 November 2026; state-machines.md section 8, reprice; domain-model.md reprice_history;
-- MSC-DEC-207; itemization.md section 5.1). Hand-written from here: the generated statements above are the table, its indexes and the counter of the order.
--
--   * THE FROZEN PRICE, ITS COMPONENTS AND ITS SNAPSHOTS ARE NEVER REWRITTEN. An approved change is a linked debit or credit: a row of order_terms_change with the signed price_delta_minor of its proposed terms. The
--     terms in force (the route, the price, the portions of the payers) come from ONE shared calculation, melarc.order_terms_in_force and its two parts, which every authorized read and the commercial gate call.
--   * TWO KINDS, CLASSIFIED BY THE SERVER AND HELD BY THE DATABASE: ROUTE_ONLY (the exact zone moves within the same service area and the same commercial mode: no money moves; requested under hub.intake.itemize,
--     decided under pricing.correction.approve) and REPRICE (the service area or the commercial mode changes, controlled repricing, MSC-DEC-207: requested under pricing.reprice.request, decided under
--     pricing.reprice.approve). The guard of the table repeats the classification for every writer.
--   * MAKER-CHECKER: the approver is the officer who acts and is not the maker, unless a Platform Admin (a setting of the transaction that the service sets from the tier of the grant, as the payer correction does).
--   * THE APPROVAL IS BOUND to the request, to the version of the order the maker read, to the route and the payer in the proposal and to the terms the checker reviewed (terms_digest, computed here from all of them).
--   * THE ORDER takes one change, its counter terms_changes, and with it, for a REPRICE, the new portions of the price in force and the commercial state the gate gives them. Nothing else of the order moves.
--   * ONE OPEN CHANGE FOR AN ORDER, none beside an open payer correction, and a payer correction is judged on the price in force.

ALTER TABLE "order_terms_change" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "order_terms_change" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "order_terms_change" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT ON "order_terms_change" TO melarc_api_runtime;
--> statement-breakpoint
-- The reads of a change: the staff of the hub under every key that judges an order's money or its terms, the vendor only the changes of its own orders that were approved (the request is Melarc's: who asked and why).
CREATE POLICY "order_terms_change_read" ON "order_terms_change" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') IN ('pricing.read', 'pickup.read', 'hub.intake.itemize', 'pricing.correction.create', 'pricing.correction.approve', 'pricing.reprice.request', 'pricing.reprice.approve')
      AND (coalesce(current_setting('melarc.authorization_key', true), '') <> 'pickup.read' OR "order_terms_change"."state" = 'APPROVED')
      AND (melarc.hub_scope_mode() = 'ALL' OR "order_terms_change"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    WHEN 'VENDOR' THEN coalesce(current_setting('melarc.authorization_key', true), '') IN ('pricing.read', 'pickup.read')
      AND "order_terms_change"."state" = 'APPROVED'
      AND "order_terms_change"."vendor_organization_id" = melarc.current_vendor_organization_id()
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "order_terms_change_probe" ON "order_terms_change" FOR SELECT USING (melarc.principal_type() = 'STAFF' AND id = melarc.scope_probe_id());
--> statement-breakpoint
CREATE POLICY "order_terms_change_insert" ON "order_terms_change" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner'
      AND ((kind = 'ROUTE_ONLY' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'hub.intake.itemize')
        OR (kind = 'REPRICE' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'pricing.reprice.request'))
      AND (melarc.hub_scope_mode() = 'ALL' OR "order_terms_change"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "order_terms_change_decide" ON "order_terms_change" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner'
      AND ((kind = 'ROUTE_ONLY' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'pricing.correction.approve')
        OR (kind = 'REPRICE' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'pricing.reprice.approve'))
      AND (melarc.hub_scope_mode() = 'ALL' OR "order_terms_change"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner'
      AND ((kind = 'ROUTE_ONLY' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'pricing.correction.approve')
        OR (kind = 'REPRICE' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'pricing.reprice.approve'))
      AND (melarc.hub_scope_mode() = 'ALL' OR "order_terms_change"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
-- What the two new keys read of an order, and the one write of the checker (the counter and, for a repricing, the portions). The maker's key may lock the order and changes nothing of it.
CREATE POLICY "order_terms_read" ON "order" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') IN ('pricing.reprice.request', 'pricing.reprice.approve')
      AND (melarc.hub_scope_mode() = 'ALL' OR "order"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "order_terms_update" ON "order" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') IN ('hub.intake.itemize', 'pricing.reprice.request', 'pricing.reprice.approve')
      AND (melarc.hub_scope_mode() = 'ALL' OR "order"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') IN ('hub.intake.itemize', 'pricing.reprice.request', 'pricing.reprice.approve')
      AND (melarc.hub_scope_mode() = 'ALL' OR "order"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
-- What a request and a decision read besides: the payer corrections of the order (the arrangement in force and the one open at a time), and the request and its intake (the arrangement the request was booked with).
CREATE POLICY "payer_correction_terms_read" ON "payer_correction" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') IN ('hub.intake.itemize', 'pricing.reprice.request', 'pricing.reprice.approve', 'pricing.read')
      AND (melarc.hub_scope_mode() = 'ALL' OR "payer_correction"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "pickup_request_terms_read" ON "pickup_request" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') IN ('hub.intake.itemize', 'pricing.correction.approve', 'pricing.reprice.request', 'pricing.reprice.approve')
      AND (melarc.hub_scope_mode() = 'ALL' OR "pickup_request"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "pickup_intake_terms_read" ON "pickup_intake" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') IN ('hub.intake.itemize', 'pricing.correction.approve', 'pricing.reprice.request', 'pricing.reprice.approve')
      AND (melarc.hub_scope_mode() = 'ALL' OR "pickup_intake"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
-- THE ARRANGEMENT IN FORCE: the latest approved payer correction's, else the order's own, else the request's: the intent and the numbers the freeze (and a correction) resolve into portions with melarc.payer_portion.
CREATE FUNCTION melarc.order_payer_arrangement(p_order uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce(
    (SELECT c.proposed FROM public.payer_correction AS c WHERE c.order_id = o.id AND c.state = 'APPROVED' ORDER BY c.decided_at DESC, c.id DESC LIMIT 1),
    o.payer_override,
    (SELECT pg_catalog.jsonb_build_object('payer_intent', r.default_payer_intent, 'split_basis', r.split_basis,
                                          'split_sender_amount_minor', r.split_sender_amount_minor, 'split_sender_percentage', r.split_sender_percentage)
       FROM public.pickup_request AS r JOIN public.pickup_intake AS i ON i.pickup_request_id = r.id
      WHERE i.id = o.pickup_intake_id)
  )
  FROM public."order" AS o WHERE o.id = p_order
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.order_payer_arrangement(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.order_payer_arrangement(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.order_payer_arrangement(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE PRICE IN FORCE: the locked price and the debits and credits of the approved changes, nothing else. Null for an order whose price has not been frozen. The frozen price is never rewritten: this is what is owed.
CREATE FUNCTION melarc.order_price_in_force(p_order uuid) RETURNS integer LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT (o.locked_price_minor + coalesce((SELECT pg_catalog.sum((c.proposed_terms ->> 'price_delta_minor')::integer)
                                              FROM public.order_terms_change AS c WHERE c.order_id = o.id AND c.state = 'APPROVED'), 0))::integer
    FROM public."order" AS o WHERE o.id = p_order AND o.locked_price_minor IS NOT NULL
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.order_price_in_force(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.order_price_in_force(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.order_price_in_force(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE TERMS IN FORCE of an order: where it goes, to what address, what it costs and how many approved changes stand behind that, with the debits and credits in the order they were approved. One answer for every reader.
CREATE FUNCTION melarc.order_terms_in_force(p_order uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT pg_catalog.jsonb_build_object(
    'destination_zone_snapshot', coalesce(latest.proposed_terms -> 'destination_zone_snapshot', o.destination_zone_snapshot),
    'location', coalesce(latest.proposed_location, o.recipient -> 'location'),
    'commercial_mode', o.commercial_mode,
    'price_total_minor', melarc.order_price_in_force(o.id),
    'changes', o.terms_changes,
    'adjustments', coalesce((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                               'id', a.id, 'kind', a.kind, 'sequence', a.sequence, 'price_delta_minor', (a.proposed_terms ->> 'price_delta_minor')::integer,
                               'decided_at', a.decided_at) ORDER BY a.sequence)
                               FROM public.order_terms_change AS a WHERE a.order_id = o.id AND a.state = 'APPROVED'), '[]'::jsonb))
    FROM public."order" AS o
    LEFT JOIN LATERAL (SELECT c.proposed_terms, c.proposed_location FROM public.order_terms_change AS c
                        WHERE c.order_id = o.id AND c.state = 'APPROVED' ORDER BY c.sequence DESC LIMIT 1) AS latest ON true
   WHERE o.id = p_order
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.order_terms_in_force(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.order_terms_in_force(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.order_terms_in_force(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE PROPOSED TERMS the database derives from the route and the price the server worked out: the debit or credit against the price in force, the arrangement in force applied to the new price, and the commercial gate
-- run from the portions it gives (zero tested first). The request writes this and the guard recomputes it, so that no writer can state terms the rules do not give.
CREATE FUNCTION melarc.order_terms_proposed(p_order uuid, p_zone jsonb, p_components jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  ord public."order"%ROWTYPE;
  total integer;
  current_price integer;
  arrangement jsonb;
  sender integer;
BEGIN
  SELECT * INTO ord FROM public."order" AS o WHERE o.id = p_order;
  IF NOT FOUND OR ord.locked_price_minor IS NULL THEN
    RAISE EXCEPTION 'terms are proposed for an order whose price is frozen' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_not_frozen';
  END IF;
  IF pg_catalog.jsonb_typeof(p_zone) IS DISTINCT FROM 'object' OR p_zone ->> 'scope' IS DISTINCT FROM 'SERVICE_AREA' OR coalesce(p_zone ->> 'zone_id', '') = '' OR coalesce(p_zone ->> 'service_area', '') = '' THEN
    RAISE EXCEPTION 'the zone of a route is a zone of a service area' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=zone_not_in_service_area';
  END IF;
  IF pg_catalog.jsonb_typeof(p_components) IS DISTINCT FROM 'object' OR pg_catalog.jsonb_typeof(p_components -> 'components') IS DISTINCT FROM 'array' OR pg_catalog.jsonb_array_length(p_components -> 'components') = 0
     OR (p_components ->> 'total_minor') IS NULL OR (p_components ->> 'total_minor') !~ '^[0-9]{1,9}$' THEN
    RAISE EXCEPTION 'a price is a total and the components it is made of' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=price_shape';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(p_components -> 'components') AS c
              WHERE (c ->> 'amount_minor') IS NULL OR (c ->> 'amount_minor') !~ '^[0-9]{1,9}$' OR (c ->> 'hub_id') IS DISTINCT FROM ord.responsible_hub_id::text)
     OR (SELECT coalesce(pg_catalog.sum((c ->> 'amount_minor')::bigint), 0) FROM pg_catalog.jsonb_array_elements(p_components -> 'components') AS c) <> (p_components ->> 'total_minor')::bigint THEN
    RAISE EXCEPTION 'every component of a price names its amount and the hub of the order and they add up to its total' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=price_shape';
  END IF;
  total := (p_components ->> 'total_minor')::integer;
  current_price := melarc.order_price_in_force(p_order);
  arrangement := melarc.order_payer_arrangement(p_order);
  IF arrangement IS NULL THEN
    RAISE EXCEPTION 'the payer arrangement of the order cannot be found' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=unresolvable';
  END IF;
  sender := melarc.payer_portion(total, arrangement);
  IF sender IS NULL OR sender < 0 THEN
    RAISE EXCEPTION 'the payer arrangement of the order cannot be resolved into portions of the new price' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=unresolvable';
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'destination_zone_snapshot', p_zone,
    'commercial_mode', ord.commercial_mode,
    'price_components_snapshot', p_components,
    'price_total_minor', total,
    'price_delta_minor', total - current_price,
    'payer_arrangement', arrangement,
    'payer_allocation', pg_catalog.jsonb_build_object('payer_intent', arrangement ->> 'payer_intent', 'split_basis', arrangement ->> 'split_basis', 'sender_minor', sender, 'recipient_minor', total - sender),
    'commercial_state', CASE WHEN sender = 0 THEN 'NO_VENDOR_CHARGE' ELSE 'PAYMENT_REQUIRED' END
  );
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.order_terms_proposed(uuid, jsonb, jsonb) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.order_terms_proposed(uuid, jsonb, jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.order_terms_proposed(uuid, jsonb, jsonb) TO melarc_api_runtime;
--> statement-breakpoint
-- THE GUARD OF A CHANGE, for every writer.
CREATE FUNCTION melarc.order_terms_change_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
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
    IF NEW.proposed_location IS NOT DISTINCT FROM (NEW.previous_terms -> 'location') THEN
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
    ELSIF previous_area = proposed_area AND (NEW.proposed_terms ->> 'commercial_mode') IS NOT DISTINCT FROM (NEW.previous_terms ->> 'commercial_mode') THEN
      RAISE EXCEPTION 'a change that neither crosses a service area nor changes the commercial mode moves no money and is not a repricing' USING ERRCODE = '23514', DETAIL = 'reason=NO_PRICING_CHANGE', HINT = 'rule=no_pricing_change';
    END IF;
    NEW.responsible_hub_id := ord.responsible_hub_id;
    NEW.vendor_organization_id := ord.vendor_organization_id;
    NEW.terms_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.jsonb_build_object(
      'order_id', NEW.order_id, 'order_version', NEW.order_version, 'kind', NEW.kind, 'location', NEW.proposed_location,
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
  IF (pg_catalog.to_jsonb(NEW) - 'state' - 'decided_by' - 'decided_at' - 'resulting_allocation' - 'resulting_commercial_state' - 'sequence' - 'decision_note' - 'version')
     IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'state' - 'decided_by' - 'decided_at' - 'resulting_allocation' - 'resulting_commercial_state' - 'sequence' - 'decision_note' - 'version') THEN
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
ALTER FUNCTION melarc.order_terms_change_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.order_terms_change_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "order_terms_change_guard" BEFORE INSERT OR UPDATE OR DELETE ON "order_terms_change"
  FOR EACH ROW EXECUTE FUNCTION melarc.order_terms_change_guard();
--> statement-breakpoint
CREATE FUNCTION melarc.order_terms_change_version() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF (pg_catalog.to_jsonb(NEW) - 'version') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version') THEN
    NEW.version := OLD.version + 1;
  ELSE
    NEW.version := OLD.version;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.order_terms_change_version() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.order_terms_change_version() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "order_terms_change_version" BEFORE UPDATE ON "order_terms_change"
  FOR EACH ROW EXECUTE FUNCTION melarc.order_terms_change_version();
--> statement-breakpoint
-- THE NOTICE OF A PRICE THAT CHANGES: written in the transaction of the decision, by the function that decides, from the request the order's intake was opened for and never from what a caller says. The lane sends
-- it, or holds it back, on its own: a provider that is down never undoes a decision, and a wording that is not approved is held back and not sent. One narrow arm admits it: the owner's own statement, under the key
-- of the checker of a repricing, for a change approved in this very transaction. **The policy names only columns the runtime login may read.**
CREATE POLICY "outbox_insert_order_repriced" ON "outbox" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'pricing.reprice.approve'
      AND event_type = 'order.terms.repriced' AND aggregate_type = 'PICKUP_REQUEST' AND operation_id = 'decideOrderTermsChange'
      AND originating_principal_type = 'STAFF' AND originating_principal_id = melarc.current_principal_id() AND rider_id IS NULL
      AND EXISTS (SELECT 1 FROM "order_terms_change" c JOIN "order" o ON o.id = c.order_id JOIN "pickup_intake" i ON i.id = o.pickup_intake_id
                   WHERE c.state = 'APPROVED' AND c.kind = 'REPRICE' AND c.decided_at = pg_catalog.transaction_timestamp()
                     AND i.pickup_request_id = "outbox"."aggregate_id" AND i.responsible_hub_id = "outbox"."responsible_hub_id")
    ELSE false
  END
);
--> statement-breakpoint
-- REQUESTING A CHANGE: as the owner, for a frozen order of the hubs of the grant, under the key of the maker of its kind, the order locked first. The proposed terms are derived here and held again by the guard.
CREATE FUNCTION melarc.request_order_terms_change(p_id uuid, p_order uuid, p_version integer, p_kind text, p_location jsonb, p_zone jsonb, p_components jsonb, p_note text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  ord public."order"%ROWTYPE;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR p_kind NOT IN ('ROUTE_ONLY', 'REPRICE')
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> (CASE p_kind WHEN 'ROUTE_ONLY' THEN 'hub.intake.itemize' ELSE 'pricing.reprice.request' END) THEN
    RAISE EXCEPTION 'a change of terms is requested by the officer who holds the key of the maker of its kind' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO ord FROM public."order" AS o WHERE o.id = p_order FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'there is no such order in the officer''s hubs' USING ERRCODE = '42501';
  END IF;
  IF ord.version <> p_version THEN
    RAISE EXCEPTION 'the order has changed since it was read' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=stale';
  END IF;
  INSERT INTO public.order_terms_change (id, order_id, responsible_hub_id, kind, requested_by, order_version, proposed_location, previous_terms, proposed_terms, terms_digest, note)
  VALUES (p_id, p_order, ord.responsible_hub_id, p_kind, melarc.current_principal_id(), p_version, p_location, '{}'::jsonb,
          melarc.order_terms_proposed(p_order, p_zone, p_components), '', p_note);
  RETURN p_id;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.request_order_terms_change(uuid, uuid, integer, text, jsonb, jsonb, jsonb, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.request_order_terms_change(uuid, uuid, integer, text, jsonb, jsonb, jsonb, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.request_order_terms_change(uuid, uuid, integer, text, jsonb, jsonb, jsonb, text) TO melarc_api_runtime;
--> statement-breakpoint
-- DECIDING A CHANGE: the change and its order locked (the change first), a rejection recorded, or an approval that names the terms the checker reviewed (the digest), writes the decision and moves the order's counter
-- and, for a repricing, its portions and its commercial state, in one change. The locked price is not touched.
CREATE FUNCTION melarc.decide_order_terms_change(p_change uuid, p_decision text, p_version integer, p_reviewed text, p_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  chg public.order_terms_change%ROWTYPE;
  ord public."order"%ROWTYPE;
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
  -- THE NOTICE: a price that changes tells the party whose portion of it changes, in this transaction. The sender (a registered vendor or a walk-in) is told by the envelope below; **the recipient has no channel
  -- yet** (the recipient's message is a later slice's, PLANNED_MESSAGES), so a decision that would change the recipient's portion is refused whole, with nothing changed: the notification is part of the rule.
  IF (chg.proposed_terms ->> 'price_delta_minor')::integer <> 0 THEN
    IF (chg.proposed_terms #>> '{payer_allocation,recipient_minor}')::integer IS DISTINCT FROM (ord.payer_allocation ->> 'recipient_minor')::integer THEN
      RAISE EXCEPTION 'the recipient whose portion would change cannot be told yet: no change of price is approved that the recipient would have to pay' USING ERRCODE = '23514', DETAIL = 'reason=NOTIFICATION_FAILED', HINT = 'rule=recipient_notice_unavailable';
    END IF;
    INSERT INTO public.outbox (id, event_type, aggregate_type, aggregate_id, responsible_hub_id, vendor_organization_id, originating_principal_type, originating_principal_id, operation_id, correlation_id, payload)
    SELECT pg_catalog.uuidv7(), 'order.terms.repriced', 'PICKUP_REQUEST', r.id, ord.responsible_hub_id, r.vendor_organization_id, 'STAFF', melarc.current_principal_id(), 'decideOrderTermsChange',
           pg_catalog.current_setting('melarc.correlation_id', true), pg_catalog.jsonb_build_object('terms_change', chg.id)
      FROM public.pickup_intake AS i JOIN public.pickup_request AS r ON r.id = i.pickup_request_id WHERE i.id = ord.pickup_intake_id;
  END IF;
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
-- THE NAMES on a change of terms (as melarc.correction_names does for a payer correction, 0114): the officers named on the changes the caller may see, read as the system for the one statement that reads the names of those
-- ids and no other column (the capability of 0106).
CREATE FUNCTION melarc.terms_change_names(p_change_ids uuid[])
RETURNS TABLE (staff_id uuid, display_name text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  staff_ids uuid[];
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('pricing.correction.create', 'pricing.correction.approve', 'hub.intake.itemize', 'pricing.reprice.request', 'pricing.reprice.approve') THEN
    RAISE EXCEPTION 'the names of a change of terms are read by the officers who make and decide corrections, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF p_change_ids IS NULL OR pg_catalog.cardinality(p_change_ids) > 1000 THEN
    RAISE EXCEPTION 'the names are asked for at most a thousand changes at a time' USING ERRCODE = '22023';
  END IF;
  SELECT coalesce(pg_catalog.array_agg(DISTINCT x.actor), ARRAY[]::uuid[]) INTO staff_ids FROM (
    SELECT c.requested_by AS actor FROM public.order_terms_change AS c WHERE c.id = ANY (p_change_ids)
    UNION
    SELECT c.decided_by FROM public.order_terms_change AS c WHERE c.id = ANY (p_change_ids)
  ) AS x WHERE x.actor IS NOT NULL;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'receiving_names', true);
  RETURN QUERY SELECT t.id, t.full_name FROM public.staff_identity AS t WHERE t.id = ANY (staff_ids) ORDER BY t.id;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.terms_change_names(uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.terms_change_names(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.terms_change_names(uuid[]) TO melarc_api_runtime;

--> statement-breakpoint
-- THE ORDER GUARD, restated from its last definition (0127) by a script that asserts each anchor: the counter of the approved changes (S1.39g) and the portions of a payer correction judged on the price in force.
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
        RAISE EXCEPTION 'the portions of a price that has been paid for or reserved are not corrected here' USING ERRCODE = '23514';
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
-- THE GUARD OF A PAYER CORRECTION, restated from its last definition (0118): a payer correction is not requested beside an open change of terms.
CREATE OR REPLACE FUNCTION melarc.payer_correction_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  act_key text := coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '');
  ord public."order"%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a payer correction is never removed' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF act_key <> 'pricing.correction.create' THEN
      RAISE EXCEPTION 'a payer correction is requested by the officer who holds the key of the maker' USING ERRCODE = '23514';
    END IF;
    SELECT * INTO ord FROM public."order" AS o WHERE o.id = NEW.order_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'a payer correction is for an order of the officer''s hubs' USING ERRCODE = '23514';
    END IF;
    IF ord.locked_at IS NULL THEN
      RAISE EXCEPTION 'a payer correction is for an order whose price is frozen: before it, the arrangement of the request is edited' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_not_frozen';
    END IF;
    IF ord.commercial_state NOT IN ('NO_VENDOR_CHARGE', 'PAYMENT_REQUIRED') THEN
      RAISE EXCEPTION 'a payer correction is for an order that has not been paid for or reserved' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_not_correctable';
    END IF;
    IF NEW.state <> 'REQUESTED' OR NEW.decided_by IS NOT NULL OR NEW.decided_at IS NOT NULL THEN
      RAISE EXCEPTION 'a payer correction begins as a request' USING ERRCODE = '23514';
    END IF;
    IF NEW.requested_by IS DISTINCT FROM melarc.current_principal_id() THEN
      RAISE EXCEPTION 'a payer correction is requested in the name of the officer who asks' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM public.order_terms_change AS t WHERE t.order_id = NEW.order_id AND t.state = 'REQUESTED') THEN
      RAISE EXCEPTION 'an order has one open correction at a time' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=correction_open';
    END IF;
    IF EXISTS (SELECT 1 FROM public.payer_correction AS c WHERE c.order_id = NEW.order_id AND c.state = 'REQUESTED') THEN
      RAISE EXCEPTION 'an order has one open payer correction at a time' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=correction_open';
    END IF;
    NEW.responsible_hub_id := ord.responsible_hub_id;
    NEW.previous_allocation := ord.payer_allocation;
    NEW.created_at := pg_catalog.clock_timestamp();
    NEW.version := 1;
    RETURN NEW;
  END IF;
  -- A decision: from REQUESTED to APPROVED or REJECTED, by the checker, once; nothing else of the row moves.
  IF OLD.state <> 'REQUESTED' THEN
    RAISE EXCEPTION 'a decided payer correction is kept as it was' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_decided';
  END IF;
  IF NEW.state NOT IN ('APPROVED', 'REJECTED') OR act_key <> 'pricing.correction.approve' THEN
    RAISE EXCEPTION 'a payer correction is decided by the officer who holds the key of the checker' USING ERRCODE = '23514';
  END IF;
  IF (pg_catalog.to_jsonb(NEW) - 'state' - 'decided_by' - 'decided_at' - 'resulting_allocation' - 'resulting_commercial_state' - 'version')
     IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'state' - 'decided_by' - 'decided_at' - 'resulting_allocation' - 'resulting_commercial_state' - 'version') THEN
    RAISE EXCEPTION 'a decision changes the state, the decider, the moment and what it wrote, and nothing else' USING ERRCODE = '23514';
  END IF;
  IF NEW.decided_by IS DISTINCT FROM melarc.current_principal_id() THEN
    RAISE EXCEPTION 'a payer correction is decided in the name of the officer who decides' USING ERRCODE = '23514';
  END IF;
  IF NEW.decided_by = OLD.requested_by AND NOT melarc.staff_holds_at_tier_p(NEW.decided_by, 'pricing.correction.approve') THEN
    RAISE EXCEPTION 'the approver of a payer correction is not its requester, unless a Platform Admin' USING ERRCODE = '23514', DETAIL = 'reason=SELF_APPROVAL_FORBIDDEN', HINT = 'rule=self_approval';
  END IF;
  NEW.decided_at := pg_catalog.transaction_timestamp();
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.payer_correction_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.payer_correction_guard() FROM PUBLIC;
--> statement-breakpoint
-- DECIDING A PAYER CORRECTION, restated from its definition (0113): the portions are of the price in force, so that a price that was changed by an approved repricing is shared and not the locked one.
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
  UPDATE public.payer_correction
     SET state = 'APPROVED', decided_by = melarc.current_principal_id(), decided_at = pg_catalog.transaction_timestamp(),
         resulting_allocation = allocation, resulting_commercial_state = outcome
   WHERE id = p_correction;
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
-- THE SUMMARY OF A CLOSED INTAKE, restated from its last definition (0122): the route and the price in force beside the locked price, which stays as it was.
CREATE OR REPLACE FUNCTION melarc.intake_summary(p_intake uuid)
RETURNS TABLE (intake_id uuid, pickup_request_id uuid, closed_at timestamp with time zone, orders jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  held public.pickup_intake%ROWTYPE;
BEGIN
  IF melarc.principal_type() NOT IN ('STAFF', 'VENDOR')
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'pickup.read' THEN
    RAISE EXCEPTION 'the summary is read by a vendor or by the staff of the hub' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO held FROM public.pickup_intake AS i WHERE i.id = p_intake AND i.state = 'CLOSED' AND i.closed_at IS NOT NULL;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  intake_id := held.id;
  pickup_request_id := held.pickup_request_id;
  closed_at := held.closed_at;
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', o.id, 'code', o.code, 'recipient_name', o.recipient ->> 'name',
           'service_area', coalesce(melarc.order_terms_in_force(o.id) -> 'destination_zone_snapshot' ->> 'service_area', melarc.order_terms_in_force(o.id) -> 'destination_zone_snapshot' ->> 'scope'),
           'size_class', o.size_class, 'locked_price_minor', o.locked_price_minor, 'price_in_force_minor', melarc.order_price_in_force(o.id), 'commercial_state', o.commercial_state,
           'payer_allocation', o.payer_allocation)
         ORDER BY o.created_at, o.id), '[]'::jsonb)
    INTO orders
    FROM public."order" AS o
   WHERE o.pickup_intake_id = p_intake AND o.locked_at IS NOT NULL AND o.commercial_state IS DISTINCT FROM 'REVERSED'
     AND (o.intake_parcel_id IS NULL OR EXISTS (SELECT 1 FROM public.intake_parcel AS p WHERE p.id = o.intake_parcel_id AND p.state = 'ARRIVED'));
  RETURN NEXT;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.intake_summary(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.intake_summary(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.intake_summary(uuid) TO melarc_api_runtime;
