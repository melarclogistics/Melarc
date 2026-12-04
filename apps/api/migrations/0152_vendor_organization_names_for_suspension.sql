-- S8.21 (SLICE-008, Milestone D), forward-only: the act that suspends a vendor, the act that lifts the suspension and the act that ends the relationship answer the vendor's organisation as `getVendorOrganization` does, **with the two officers
-- named**, and the one function that gives those names (`melarc.vendor_organization_names`, 0140, restated by 0142) judged only the keys that read, make and decide an application. It is restated with the three keys of the new acts, and with nothing else
-- changed: the officers' names of the organisations **of the caller's hubs**, as the caller's own policies show them. Applied as melarc_migration_elevated, a member of melarc_owner.

CREATE OR REPLACE FUNCTION melarc.vendor_organization_names(p_organization_ids uuid[])
RETURNS TABLE (staff_id uuid, display_name text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  staff_ids uuid[];
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('vendor.read', 'vendor.organization.create', 'vendor.organization.approve', 'vendor.suspension.create', 'vendor.suspension.lift', 'vendor.organization.terminate') THEN
    RAISE EXCEPTION 'the names on a vendor application are read by the officers who read, make, decide, suspend, reactivate and end applications, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF p_organization_ids IS NULL OR pg_catalog.cardinality(p_organization_ids) > 1000 THEN
    RAISE EXCEPTION 'the names are asked for at most a thousand organisations at a time' USING ERRCODE = '22023';
  END IF;
  -- As the caller: the officers named on the organisations the caller may see **and whose hub the grant reaches** (the organisation's own policies hold the key and, for a creator, the row it made; the hub is held here).
  SELECT coalesce(pg_catalog.array_agg(DISTINCT x.actor), ARRAY[]::uuid[]) INTO staff_ids FROM (
    SELECT o.created_by AS actor FROM public.vendor_organization AS o
     WHERE o.id = ANY (p_organization_ids)
       AND (melarc.hub_scope_mode() = 'ALL' OR o.responsible_hub_id = ANY (melarc.authorized_hub_ids()))
    UNION
    SELECT o.decided_by FROM public.vendor_organization AS o
     WHERE o.id = ANY (p_organization_ids)
       AND (melarc.hub_scope_mode() = 'ALL' OR o.responsible_hub_id = ANY (melarc.authorized_hub_ids()))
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
