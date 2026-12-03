-- S8.26 (SLICE-008, Milestone D; `MSC-DEC-414`, closing `OQ-128`; state-machines.md section 21), forward-only. Applied as melarc_migration_elevated, a member of melarc_owner.
--
-- THE PROBLEM. The derived eligibility of a vendor (`getVendorOperationalEligibility`, S8.17) reads **separately** the four conditions: the organisation's standing, the financial standing, the allowance and **a vendor-level security
-- or risk hold**. The hold is a global control that only an all-hub reader of vendors may read (data-scope-registry.md section 4.3), and an officer of one hub who asks whether a vendor may book must be told what the hold
-- means for the answer **without being told that a hold exists, who raised it or why**.
--
-- THE FUNCTION. `melarc.vendor_security_hold_open(organisation)`: staff under `vendor.read` only, for an organisation in a hub of the caller's grant (judged as the caller reads it), and then, as the system under the capability
-- `vendor_eligibility` and as the owner (the policy of `0149` that admits it), whether **any** hold on the organisation is `OPEN`: one boolean, and nothing of a hold. NULL for an organisation the caller does not reach.

CREATE FUNCTION melarc.vendor_security_hold_open(p_organization_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  reached boolean;
  held boolean;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'vendor.read' THEN
    RAISE EXCEPTION 'whether a vendor is under a security hold is read, as an effect on its eligibility, by staff under the key that reads vendors, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF p_organization_id IS NULL THEN
    RETURN NULL;
  END IF;
  -- As the caller: the organisation the caller may see and whose hub the grant reaches.
  SELECT EXISTS (
    SELECT 1 FROM public.vendor_organization AS o
     WHERE o.id = p_organization_id
       AND (melarc.hub_scope_mode() = 'ALL' OR o.responsible_hub_id = ANY (melarc.authorized_hub_ids()))
  ) INTO reached;
  IF NOT reached THEN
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
ALTER FUNCTION melarc.vendor_security_hold_open(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.vendor_security_hold_open(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.vendor_security_hold_open(uuid) TO melarc_api_runtime;
