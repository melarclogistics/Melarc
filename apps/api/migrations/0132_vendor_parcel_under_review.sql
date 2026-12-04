-- STAGE 7, WHAT A VENDOR IS TOLD OF A PARCEL THAT HAS NOT BEEN FOUND (Run K, 28 November 2026: OB-S1-176, the vendor's smallest public status that tells *awaiting a decision* from *final non-receipt*; the Product Owner's approval
-- of 28 November 2026). Hand-written throughout: no table changes.
--
-- A parcel that the hub has marked MISSING is not yet a parcel that did not arrive: a senior officer may still decide (and a late arrival may still be taken). Until Stage 7 a vendor who read the order of such a parcel was
-- told `MISSING`, which the Vendor's screens word as "Parcel not received. Nothing to pay." That is a final word for a case that is not final. `melarc.vendor_order_parcel_state(order)` now answers:
--
--   * `MISSING` only once the intake's missing parcels were WRITTEN OFF by a senior officer's decision (the adjudication finding of that outcome), and
--   * `UNDER_REVIEW` while the parcel is marked missing and no write-off has been decided: the vendor is told the parcel is being looked into, and nothing is said of a charge either way.
--
-- Every other state is told as it was. The staff are told the real state (`MISSING`) as before: this changes what a vendor reads and nothing else. The owner reads the findings of the vendor's own intake under a policy of its
-- own that names the vendor's organisation through its order and admits only a write-off, as 0122 does for the parcel; a statement of the runtime login as a vendor still reaches no row of either table.

CREATE POLICY "pickup_intake_finding_vendor_writeoff_read" ON "pickup_intake_finding" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'VENDOR' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'pricing.read'
      AND "pickup_intake_finding"."kind" = 'ADJUDICATION' AND "pickup_intake_finding"."outcome" = 'WRITTEN_OFF'
      AND EXISTS (
        SELECT 1 FROM public."order" AS o
         WHERE o.pickup_intake_id = "pickup_intake_finding"."pickup_intake_id"
           AND o.vendor_organization_id = melarc.current_vendor_organization_id()
           AND o.commercial_state IS DISTINCT FROM 'REVERSED')
    ELSE false
  END
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION melarc.vendor_order_parcel_state(p_order uuid)
RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  parcel_state text;
  held_intake uuid;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'VENDOR'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'pricing.read' THEN
    RAISE EXCEPTION 'the state of the parcel of an order is told to the vendor of the order, and to nobody else by this function' USING ERRCODE = '42501';
  END IF;
  SELECT p.state, o.pickup_intake_id INTO parcel_state, held_intake
    FROM public."order" AS o
    JOIN public.intake_parcel AS p ON p.id = o.intake_parcel_id
   WHERE o.id = p_order
     AND o.vendor_organization_id = melarc.current_vendor_organization_id()
     AND o.commercial_state IS DISTINCT FROM 'REVERSED';
  IF parcel_state = 'MISSING' AND NOT EXISTS (
       SELECT 1 FROM public.pickup_intake_finding AS f
        WHERE f.pickup_intake_id = held_intake AND f.kind = 'ADJUDICATION' AND f.outcome = 'WRITTEN_OFF') THEN
    RETURN 'UNDER_REVIEW';
  END IF;
  RETURN parcel_state;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.vendor_order_parcel_state(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.vendor_order_parcel_state(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.vendor_order_parcel_state(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE HISTORY OF AN ORDER'S APPROVED CHANGES IS BOUNDED (Run K, finding 9 of the review of 27 November 2026): `melarc.order_terms_in_force`, restated from its definition (0129), lists the LAST TWENTY-FIVE approved changes
-- of the order (oldest of them first, as it did), and `changes` still counts all of them. An order that is moved again and again no longer makes an answer that grows with its history: the earlier changes are read, a page at a
-- time, from `listOrderTermsChanges` (`order_id`, `state=APPROVED`), which has always been paged. Nothing else of the function changes: the terms in force are those of the latest approved change, whatever the window.
CREATE OR REPLACE FUNCTION melarc.order_terms_in_force(p_order uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT pg_catalog.jsonb_build_object(
    'destination_zone_snapshot', coalesce(latest.proposed_terms -> 'destination_zone_snapshot', o.destination_zone_snapshot),
    'location', coalesce(latest.proposed_location, o.recipient -> 'location'),
    'commercial_mode', o.commercial_mode,
    'price_total_minor', melarc.order_price_in_force(o.id),
    'changes', o.terms_changes,
    'adjustments', coalesce((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                               'id', w.id, 'kind', w.kind, 'sequence', w.sequence, 'price_delta_minor', (w.proposed_terms ->> 'price_delta_minor')::integer,
                               'decided_at', w.decided_at) ORDER BY w.sequence)
                               FROM (SELECT a.id, a.kind, a.sequence, a.proposed_terms, a.decided_at FROM public.order_terms_change AS a
                                      WHERE a.order_id = o.id AND a.state = 'APPROVED' ORDER BY a.sequence DESC LIMIT 25) AS w), '[]'::jsonb))
    FROM public."order" AS o
    LEFT JOIN LATERAL (SELECT c.proposed_terms, c.proposed_location FROM public.order_terms_change AS c
                        WHERE c.order_id = o.id AND c.state = 'APPROVED' ORDER BY c.sequence DESC LIMIT 1) AS latest ON true
   WHERE o.id = p_order
$$;
