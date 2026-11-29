-- STAGE 7, THE FINAL REVIEW OF 28 NOVEMBER 2026, FINDING 2: THE DATABASE GIVES A VENDOR'S CONTEXT THE PUBLIC RESULT OF AN APPROVED CHANGE AND NOT THE RECORD. Hand-written: no table changes.
--
-- The read policy of `order_terms_change` (0129) admitted an owning vendor's approved rows under `pricing.read` and `pickup.read`, and the runtime login holds `SELECT` on the whole table, so a statement made in a vendor's
-- context reached every column of such a row: the proposed address of the recipient, the officers who asked and decided, and their notes. The HTTP presenters already chose the public members; the database did not. A row
-- policy decides which rows are seen, not which columns, so the vendor arm of the policy now admits the owner only (the one pattern of this schema: 0112, 0122, 0132), and the vendor's public results are told by
-- functions that run as the owner and select the public members alone:
--
--   * `melarc.order_price_in_force` and `melarc.order_terms_in_force` become `SECURITY DEFINER` (their bodies are 0129's and 0132's; the one change is that the route a vendor is told is the public route, the service area and
--     the zone as named, never an officer's authorization note or the alias, and never the address: the function itself says so for a VENDOR principal). A staff reader is told what it was told; its rows are still the
--     policy's, since the owner is subject to the policy of every table it reads, and the policy still names the principal, the key and the hub or the organisation of the session.
--   * `melarc.order_terms_adjustments` is the page of the approved changes of an order a vendor and an officer read from `listOrderTermsAdjustments` (the identifier, the kind, the sequence, the signed price delta and the
--     moment: nothing else), newest first, from the position it is given.
--
-- A statement of the runtime login as a vendor still reaches no row of `order_terms_change`.

DROP POLICY "order_terms_change_read" ON "order_terms_change";
--> statement-breakpoint
CREATE POLICY "order_terms_change_read" ON "order_terms_change" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') IN ('pricing.read', 'pickup.read', 'hub.intake.itemize', 'pricing.correction.create', 'pricing.correction.approve', 'pricing.reprice.request', 'pricing.reprice.approve')
      AND (coalesce(current_setting('melarc.authorization_key', true), '') <> 'pickup.read' OR "order_terms_change"."state" = 'APPROVED')
      AND (melarc.hub_scope_mode() = 'ALL' OR "order_terms_change"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    WHEN 'VENDOR' THEN current_user = 'melarc_owner'
      AND coalesce(current_setting('melarc.authorization_key', true), '') IN ('pricing.read', 'pickup.read')
      AND "order_terms_change"."state" = 'APPROVED'
      AND "order_terms_change"."vendor_organization_id" = melarc.current_vendor_organization_id()
    ELSE false
  END
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION melarc.order_price_in_force(p_order uuid) RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT (o.locked_price_minor + coalesce((SELECT pg_catalog.sum((c.proposed_terms ->> 'price_delta_minor')::integer)
                                              FROM public.order_terms_change AS c WHERE c.order_id = o.id AND c.state = 'APPROVED'), 0))::integer
    FROM public."order" AS o WHERE o.id = p_order AND o.locked_price_minor IS NOT NULL
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION melarc.order_terms_in_force(p_order uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT pg_catalog.jsonb_build_object(
    'destination_zone_snapshot',
      CASE WHEN melarc.principal_type() = 'VENDOR'
           THEN pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
                  'scope', coalesce(latest.proposed_terms -> 'destination_zone_snapshot', o.destination_zone_snapshot) -> 'scope',
                  'zone_id', coalesce(latest.proposed_terms -> 'destination_zone_snapshot', o.destination_zone_snapshot) -> 'zone_id',
                  'zone_code', coalesce(latest.proposed_terms -> 'destination_zone_snapshot', o.destination_zone_snapshot) -> 'zone_code',
                  'zone_name', coalesce(latest.proposed_terms -> 'destination_zone_snapshot', o.destination_zone_snapshot) -> 'zone_name',
                  'service_area', coalesce(latest.proposed_terms -> 'destination_zone_snapshot', o.destination_zone_snapshot) -> 'service_area'))
           ELSE coalesce(latest.proposed_terms -> 'destination_zone_snapshot', o.destination_zone_snapshot) END,
    'location', CASE WHEN melarc.principal_type() = 'VENDOR' THEN '{}'::jsonb ELSE coalesce(latest.proposed_location, o.recipient -> 'location') END,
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
--> statement-breakpoint
CREATE FUNCTION melarc.order_terms_adjustments(p_order uuid, p_before integer, p_limit integer)
RETURNS TABLE (id uuid, kind text, sequence integer, price_delta_minor integer, decided_at timestamp with time zone)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT c.id, c.kind, c.sequence, (c.proposed_terms ->> 'price_delta_minor')::integer, c.decided_at
    FROM public.order_terms_change AS c
   WHERE c.order_id = p_order AND c.state = 'APPROVED'
     AND (p_before IS NULL OR c.sequence < p_before)
   ORDER BY c.sequence DESC
   LIMIT p_limit
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.order_terms_adjustments(uuid, integer, integer) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.order_terms_adjustments(uuid, integer, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.order_terms_adjustments(uuid, integer, integer) TO melarc_api_runtime;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.order_price_in_force(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.order_price_in_force(uuid) TO melarc_api_runtime;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.order_terms_in_force(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.order_terms_in_force(uuid) TO melarc_api_runtime;
