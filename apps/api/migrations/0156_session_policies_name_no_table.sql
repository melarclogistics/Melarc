-- SLICE-008, a correction found by the whole database suite, which the targeted runs of the slice had not reached (the first gate that ran every database file): the two policies that migration 0149 added to `session`, for the
-- ending of a vendor's live sessions by a suspension, named `vendor_account` and `vendor_organization` in a subselect. A policy is expanded into every statement on its table, and the planner takes a lock on every table such a
-- statement names, those of the policies included and, through their own policies, `pickup_request`, `pickup_stop` and the rest, whether or not the branch of the policy ever runs. Every authentication reads `session`, so every
-- request of every principal waited for any exclusive lock on those tables (a migration's, a maintenance statement's, a test's that holds one to stall a lookup), and no request could be told who it was while one was held:
-- four database tests that hold an exclusive lock on the request's table to stall one statement (two of the lookup's failure, one of its slot, one of the count of a pickup) were answered at the session lookup, before they reached
-- the statement they hold.
-- The earlier policies of `session` name no table at all (0030: "these policies name no table a login without a privilege on `staff_identity` could not read"; 0040 binds the rider's sessions to the principal the operation has
-- locked), and that is the rule the two of 0149 broke.
--
-- The subselect moves into a function that the planner does not expand: it is run when the branch is (a staff member under the key of the suspension), and not for the lookup of a session, the signing out of one or any other statement. It
-- is the invoker's, not a definer's, so the rows it reads are the rows the subselect read (the invoker's own scope and row-level security), and the policies keep their branch, their conditions and their meaning. Nothing else changes: the
-- same function, written in the policy, is what 0149 wrote as a subselect.
CREATE FUNCTION melarc.vendor_account_in_hub_scope(p_account uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.vendor_account AS a JOIN public.vendor_organization AS o ON o.id = a.vendor_organization_id
     WHERE a.id = p_account AND (melarc.hub_scope_mode() = 'ALL' OR o.responsible_hub_id = ANY (melarc.authorized_hub_ids())));
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.vendor_account_in_hub_scope(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.vendor_account_in_hub_scope(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.vendor_account_in_hub_scope(uuid) TO melarc_api_runtime;
--> statement-breakpoint
ALTER POLICY "session_suspension_select" ON "session" USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.suspension.create'
      AND principal_type = 'VENDOR'
      AND melarc.vendor_account_in_hub_scope(session.principal_id)
    ELSE false
  END
);
--> statement-breakpoint
ALTER POLICY "session_suspension_update" ON "session" USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.suspension.create'
      AND principal_type = 'VENDOR' AND terminated_at IS NULL
      AND melarc.vendor_account_in_hub_scope(session.principal_id)
    ELSE false
  END
);
