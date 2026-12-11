-- D-08-13 (SLICE-008; the Product Owner's decision of 6 December 2026; state-machines.md section 21; AC-VSUSP-18), forward-only. Applied as melarc_migration_elevated, a member of melarc_owner.
--
-- THE PROBLEM. While any security hold on a vendor is open, the vendor may not book (`MSC-DEC-414`): the derived eligibility has said so since `0154`, and from this change the booking itself refuses
-- (`createPickupRequest`, `SENDER_NOT_ELIGIBLE`), for the office and for the vendor booking for itself. The hold is a global control that only an all-hub reader of vendors may read: the booking must
-- learn whether a hold is open **without anyone learning that a hold exists, who raised it or why**, and `0154`'s function admits only staff under `vendor.read`.
--
-- THE FUNCTION. `melarc.vendor_booking_hold_open(organisation)`: staff or a vendor under `pickup.request.create` only; a staff caller for an organisation in a hub of the grant (judged as the caller reads
-- it), a vendor for its own organisation; and then, as the system under the capability `vendor_eligibility` and as the owner (the policy of `0149` that admits it, as in `0154`), whether **any** hold on
-- the organisation is `OPEN`: one boolean, and nothing of a hold. NULL for an organisation the caller does not reach.

CREATE FUNCTION melarc.vendor_booking_hold_open(p_organization_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  reached boolean;
  held boolean;
BEGIN
  IF melarc.principal_type() NOT IN ('STAFF', 'VENDOR')
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'pickup.request.create' THEN
    RAISE EXCEPTION 'whether a vendor is under a security hold is read, for a booking, by staff or the vendor under the key that books, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF p_organization_id IS NULL THEN
    RETURN NULL;
  END IF;
  IF melarc.principal_type() = 'VENDOR' THEN
    -- A vendor books for its own organisation alone.
    reached := p_organization_id = melarc.current_vendor_organization_id();
  ELSE
    -- As the caller: the organisation the caller may see and whose hub the grant reaches.
    SELECT EXISTS (
      SELECT 1 FROM public.vendor_organization AS o
       WHERE o.id = p_organization_id
         AND (melarc.hub_scope_mode() = 'ALL' OR o.responsible_hub_id = ANY (melarc.authorized_hub_ids()))
    ) INTO reached;
  END IF;
  IF reached IS NOT TRUE THEN
    RETURN NULL;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'vendor_eligibility', true);
  SELECT EXISTS (
    SELECT 1 FROM public.security_risk_hold AS h WHERE h.vendor_organization_id = p_organization_id AND h.state = 'OPEN'
  ) INTO held;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN held;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.vendor_booking_hold_open(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.vendor_booking_hold_open(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.vendor_booking_hold_open(uuid) TO melarc_api_runtime;
