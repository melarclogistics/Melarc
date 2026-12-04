-- S8.9 and S8.10 (SLICE-008, Milestone A; contract 5.125.0), forward-only: nothing an earlier migration created is amended. Applied as melarc_migration_elevated, a member of melarc_owner.
--
-- THE NAMES OF THE TWO OFFICERS of an application (`created_by_name`, `decided_by_name`), as a payer correction names its two (`melarc.correction_names`, migration 0114): the display names of the
-- maker and the decider of the organisations the **caller's own read shows**, for staff under `vendor.read`, `vendor.organization.create` or `vendor.organization.approve` and for nobody else
-- (42501), at most a thousand organisations at a time (22023). The ids are collected as the caller, under the policies of the organisation (a creator reads only the pending row it made,
-- an approver and a reader the organisations of their grant), and the names are read as the system under the capability of migration 0106, for the one statement that reads those ids and no
-- other column of the identity. The function reads no phone, no email and no status: a name and the identity it belongs to.

CREATE FUNCTION melarc.vendor_organization_names(p_organization_ids uuid[])
RETURNS TABLE (staff_id uuid, display_name text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  staff_ids uuid[];
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('vendor.read', 'vendor.organization.create', 'vendor.organization.approve') THEN
    RAISE EXCEPTION 'the names on a vendor application are read by the officers who read, make and decide applications, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF p_organization_ids IS NULL OR pg_catalog.cardinality(p_organization_ids) > 1000 THEN
    RAISE EXCEPTION 'the names are asked for at most a thousand organisations at a time' USING ERRCODE = '22023';
  END IF;
  -- As the caller: the officers named on the organisations the caller may see.
  SELECT coalesce(pg_catalog.array_agg(DISTINCT x.actor), ARRAY[]::uuid[]) INTO staff_ids FROM (
    SELECT o.created_by AS actor FROM public.vendor_organization AS o WHERE o.id = ANY (p_organization_ids)
    UNION
    SELECT o.decided_by FROM public.vendor_organization AS o WHERE o.id = ANY (p_organization_ids)
  ) AS x WHERE x.actor IS NOT NULL;
  -- As the system, for the one statement that reads the names of those ids and no other column (the capability of 0106).
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'receiving_names', true);
  RETURN QUERY SELECT t.id, t.full_name FROM public.staff_identity AS t WHERE t.id = ANY (staff_ids) ORDER BY t.id;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.vendor_organization_names(uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.vendor_organization_names(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.vendor_organization_names(uuid[]) TO melarc_api_runtime;
