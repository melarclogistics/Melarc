-- S8.17 (SLICE-008, Milestone C; data-scope-registry.md sections 4.3 and 5.2), forward-only. Applied as melarc_migration_elevated, a member of melarc_owner.
--
-- THE PROBLEM. `getVendorOperationalEligibility` (`vendor.read`, at the caller's scope) is the derived, lossy answer to "may this vendor book today and does its vendor-paid portion need prepayment". It exists so that an officer of one
-- hub can act **without reading the restricted global control records** (contract, the operation's description): the account allowance is read by an all-hub `vendor.read` and not by an ordinary hub's staff (0139, the registry's
-- C1 restriction). The answer needs the allowance's state, so the one place that may read it for such a caller is a function that judges the caller first and returns the state alone.
--
-- THE FUNCTION. `melarc.vendor_allowance_state_for_eligibility(organization)`: staff under `vendor.read` only; the organisation must be in a hub of the caller's grant (or the grant is all-hub), judged as the caller reads it;
-- then, as the system under the capability `vendor_eligibility` and as the owner, the one statement that reads the state of that organisation's allowance, and nothing else of the row (never who decided it, when or why).
-- The policy that admits the capability names the owner too: a statement of any other login that asserts the label reaches no row. Returns NULL for an organisation the caller does not reach, and for none that exists.

CREATE POLICY "vendor_account_allowance_eligibility_read" ON "vendor_account_allowance" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'vendor_eligibility' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint

CREATE FUNCTION melarc.vendor_allowance_state_for_eligibility(p_organization_id uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  reached boolean;
  allowance_state text;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'vendor.read' THEN
    RAISE EXCEPTION 'the allowance state behind a vendor''s eligibility is read by staff under the key that reads vendors, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF p_organization_id IS NULL THEN
    RETURN NULL;
  END IF;
  -- As the caller: the organisation the caller may see and whose hub the grant reaches (the organisation's own policy names the key and no hub, 0034; the hub is held here, as in 0142).
  SELECT EXISTS (
    SELECT 1 FROM public.vendor_organization AS o
     WHERE o.id = p_organization_id
       AND (melarc.hub_scope_mode() = 'ALL' OR o.responsible_hub_id = ANY (melarc.authorized_hub_ids()))
  ) INTO reached;
  IF NOT reached THEN
    RETURN NULL;
  END IF;
  -- As the system, for the one statement that reads the state of that organisation's allowance and no other column.
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'vendor_eligibility', true);
  SELECT a.state INTO allowance_state FROM public.vendor_account_allowance AS a WHERE a.vendor_organization_id = p_organization_id;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN allowance_state;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.vendor_allowance_state_for_eligibility(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.vendor_allowance_state_for_eligibility(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.vendor_allowance_state_for_eligibility(uuid) TO melarc_api_runtime;
