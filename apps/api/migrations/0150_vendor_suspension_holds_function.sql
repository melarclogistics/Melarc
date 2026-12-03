-- S8.21 (SLICE-008, Milestone D; domain-model.md section 6.17; the Product Owner's decision of 30 November 2026, D-08-01: only orders get a hold row), forward-only. Applied as melarc_migration_elevated, a member of melarc_owner.
--
-- THE PROBLEM. A suspension holds **one row for each non-terminal order of the vendor**, and the `order` table is read under no key of staff but the owner's (the hub's read does not open the money). The one place that
-- may read the vendor's orders for a suspension is a function that judges the caller first and writes the holds itself.
--
-- THE FUNCTION. `melarc.create_vendor_suspension_holds(suspension)`: staff under `vendor.suspension.create` only, for the suspension **the caller has just made and still reads** (open, made by the caller, in the caller's hubs); then, as
-- the system under the capability `vendor_suspension` and as the owner, one `HELD` hold for each order of the suspension's organisation that is **not terminal**. **Terminal** is read from the order's own record and nothing is
-- invented: delivered, returned to the vendor, handed to a carrier in a station drop (the one mode in which that is the end), an order whose arrival was reversed, and an order financially closed. A hold names the order's
-- own hub (the composite key to the order makes it so) and records where the item is **only where the order's state says so**: with a rider for an order assigned or out for delivery, null (the responsible hub holds it)
-- for every other. No run is named, because no delivery run exists to name. The function writes no order, no price and no obligation, and returns how many holds it made.

CREATE POLICY "order_suspension_read" ON "order" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'vendor_suspension' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint

CREATE FUNCTION melarc.create_vendor_suspension_holds(p_suspension_id uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  suspension record;
  vendor_label text;
  made integer;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'vendor.suspension.create' THEN
    RAISE EXCEPTION 'the items of a suspension are held by the act that suspends a vendor, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF p_suspension_id IS NULL THEN
    RAISE EXCEPTION 'the holds are made for one suspension' USING ERRCODE = '22023';
  END IF;
  -- As the caller: the suspension is open, is the caller's own and is in the caller's hubs (its own policy holds the key and the hub).
  SELECT s.id, s.vendor_organization_id, s.grounds, s.reason, s.suspended_by INTO suspension
    FROM public.vendor_suspension AS s
   WHERE s.id = p_suspension_id AND s.lifted_at IS NULL AND s.suspended_by = melarc.current_principal_id();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the suspension is not an open one of the caller in its hubs' USING ERRCODE = '42501';
  END IF;
  -- The vendor's name, as the caller reads it: a hold carries it, so that the worklist of a hub need read no organisation.
  SELECT coalesce(o.trading_name, o.legal_name) INTO vendor_label FROM public.vendor_organization AS o WHERE o.id = suspension.vendor_organization_id;
  IF vendor_label IS NULL THEN
    RAISE EXCEPTION 'the organisation of the suspension is not one the caller reads' USING ERRCODE = '42501';
  END IF;

  -- As the system, for the two statements that read the vendor's orders and write their holds.
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'vendor_suspension', true);
  INSERT INTO public.vendor_suspension_hold (
    id, vendor_suspension_id, vendor_organization_id, vendor_name, order_id, order_code, responsible_hub_id, custody_location, state, grounds, reason, created_by
  )
  SELECT pg_catalog.gen_random_uuid(), suspension.id, suspension.vendor_organization_id, vendor_label, o.id, o.code, o.responsible_hub_id,
         CASE WHEN o.fulfilment_state IN ('ASSIGNED', 'OUT_FOR_DELIVERY') THEN 'With a rider' ELSE NULL END,
         'HELD', suspension.grounds, suspension.reason, suspension.suspended_by
    FROM public."order" AS o
   WHERE o.vendor_organization_id = suspension.vendor_organization_id
     AND o.fulfilment_state NOT IN ('DELIVERED', 'RETURNED_TO_VENDOR')
     AND NOT (o.fulfilment_state = 'HANDED_TO_CARRIER' AND o.commercial_mode = 'STATION_DROP')
     AND o.commercial_state IS DISTINCT FROM 'REVERSED'
     AND o.commercial_state IS DISTINCT FROM 'CLOSED';
  GET DIAGNOSTICS made = ROW_COUNT;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN made;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.create_vendor_suspension_holds(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.create_vendor_suspension_holds(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.create_vendor_suspension_holds(uuid) TO melarc_api_runtime;
