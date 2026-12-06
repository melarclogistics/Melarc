-- The review of 6 December 2026 (SLICE-009, Milestone D; findings 1 and 8 of the external review), forward-only: nothing an earlier migration created is amended but the two functions restated below (the guard of the bundle change of 0168 and the history of 0168), each with the same signature, owner and grants. Applied as
-- melarc_migration_elevated. The first statement is the generated part (drizzle-kit, from src/staff/bundle-change.schema.ts); the rest is by hand.
--
--   * THE REASON OF A PROPOSAL IS HELD BY THE TABLE, for every writer (finding 8). The application validated it (REASON_REQUIRED, REASON_NOT_ACTIVE) and the table checked only that it was not blank, so any writer that did not ask the application could store a code the catalogue does not hold, one of another domain, or
--     a retired one, and the history would show it as it was typed. The guard of a proposal now refuses (`23514`, constraint name `bundle_change_reason_valid`, for the cluster administrator as for the API's login) a reason that is not **a row of the catalogue, of the domain `BUNDLE_CHANGE`, active, and permitted for
--     `proposeBundleChange`** at the moment of the proposal. **Validity is judged once, at the proposal**: a reason retired afterwards does not stop the change from being decided (the guard's update arm never reads the catalogue) and does not change what the history shows, because the history reads the row's own
--     label whatever its `active` flag. The foreign key above (`ON DELETE restrict`) keeps the row of any reason a change was made with, so that the history has its words for as long as the change exists and **falls back on no stored text**: the history joins the catalogue and no longer coalesces the label with the code.
--   * A ROLE THAT NEEDS AN AUTHENTICATOR IS APPROVED ONLY FOR A PERSON WHO HOLDS A PROVEN ONE (finding 1; D-09-22, open). A promotion of a person who set a password in an ordinary role into a privileged bundle ends their sessions and leaves them a password that leads to a second step they cannot take: setup needs a credential of
--     generation zero, a reset needs a factor (or an unfinished reset), a recovery leaves factors alone. The application refuses it first (`STATE_CONFLICT`, rule `authenticator_required`), at the proposal and at the decision; the guard now holds the same rule for **the login that decides** (a STAFF context under the key of the
--     approval, which has locked the person): an `APPROVED` decision whose bundle proposed is privileged needs an `ACTIVE` factor of the person (`23514`, constraint name `bundle_change_privileged_needs_authenticator`), after the tier of the decider has been answered. The factor is read by a function of its own
--     (`melarc.staff_has_active_factor`), which answers for the identity this transaction has locked under the approval's key and for no other, because the factors are not readable by the key. A refusal and a decision into a bundle that needs none are never asked it. The cluster administrator and the migration identity are not
--     writers of a decision and are not judged by it.
ALTER TABLE "bundle_change" ADD CONSTRAINT "bundle_change_reason_fkey" FOREIGN KEY ("reason_code") REFERENCES "public"."reason_code"("code") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint

-- Whether the person holds a proven (`ACTIVE`) factor, for the identity the transaction has locked under the key of the approval and for no other. The facts function of 0168 answers the same fact for the application; this is the table's own question, asked by the guard of the change.
CREATE FUNCTION melarc.staff_has_active_factor(p_identity uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  held boolean;
BEGIN
  IF previous_type <> 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'permission.bundle.approve'
     OR p_identity IS NULL
     OR nullif(pg_catalog.current_setting('melarc.locked_identity', true), '')::uuid IS DISTINCT FROM p_identity THEN
    RAISE EXCEPTION 'whether a person holds a proven authenticator is asked under the key of the approval of a bundle change, for the identity the transaction has locked' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'authentication', true);
  SELECT EXISTS (SELECT 1 FROM public.mfa_factor AS f WHERE f.staff_identity_id = p_identity AND f.status = 'ACTIVE') INTO held;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN held;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.staff_has_active_factor(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.staff_has_active_factor(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.staff_has_active_factor(uuid) TO melarc_api_runtime;
--> statement-breakpoint

-- THE GUARD OF THE CHANGE (0168), restated whole: its shapes, the immutability of what the decision does not write, the moment, the exclusion of the proposer and the tier of a privileged bundle are unchanged; **the reason of a proposal** (finding 8) and **the authenticator of an approval into a privileged
-- bundle** (finding 1) are new. It runs as the writer, under that writer's row-level security (a staff context reads the catalogue), adds no privilege and no capability.
CREATE OR REPLACE FUNCTION melarc.bundle_change_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  person_status text;
  person_bundle uuid;
  decider_is_p boolean;
  touches_privileged boolean;
  to_privileged boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'PROPOSED' OR NEW.approved_by IS NOT NULL OR NEW.decided_at IS NOT NULL THEN
      RAISE EXCEPTION 'a bundle change is proposed undecided' USING ERRCODE = '23514';
    END IF;
    SELECT i.status, i.role_bundle_id INTO person_status, person_bundle FROM public.staff_identity AS i WHERE i.id = NEW.staff_identity_id;
    IF person_status IS DISTINCT FROM 'ACTIVE' THEN
      RAISE EXCEPTION 'a bundle change is proposed for a staff identity that is active' USING ERRCODE = '23514';
    END IF;
    IF person_bundle IS DISTINCT FROM NEW.from_role_bundle_id THEN
      RAISE EXCEPTION 'a bundle change is proposed against the bundle the person holds' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.role_bundle AS b WHERE b.id = NEW.to_role_bundle_id AND b.audience = 'STAFF') THEN
      RAISE EXCEPTION 'a bundle change proposes a bundle of the staff audience' USING ERRCODE = '23514';
    END IF;
    -- The reason is one of the proposal's own domain, active and permitted for it, as the application asks of the catalogue (the validator): judged here, once, for every writer.
    IF NOT EXISTS (
         SELECT 1
           FROM public.reason_code AS r
          WHERE r.code = NEW.reason_code
            AND r.domain = 'BUNDLE_CHANGE'
            AND r.active
            AND r.permitted_operations IS NOT NULL
            AND 'proposeBundleChange' = ANY (r.permitted_operations)) THEN
      RAISE EXCEPTION 'a bundle change is proposed with a reason of its own domain that is active and permitted for the proposal'
        USING ERRCODE = '23514', CONSTRAINT = 'bundle_change_reason_valid';
    END IF;
    RETURN NEW;
  END IF;

  -- An update is the decision of a change that is proposed, and nothing else.
  IF OLD.state <> 'PROPOSED' THEN
    RAISE EXCEPTION 'a decided bundle change is never edited' USING ERRCODE = '23514';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.staff_identity_id IS DISTINCT FROM OLD.staff_identity_id
     OR NEW.from_role_bundle_id IS DISTINCT FROM OLD.from_role_bundle_id
     OR NEW.to_role_bundle_id IS DISTINCT FROM OLD.to_role_bundle_id
     OR NEW.proposed_by IS DISTINCT FROM OLD.proposed_by
     OR NEW.reason_code IS DISTINCT FROM OLD.reason_code
     OR NEW.proposed_at IS DISTINCT FROM OLD.proposed_at THEN
    RAISE EXCEPTION 'a bundle change keeps its person, its bundles, its reason, its proposer and its moment' USING ERRCODE = '23514';
  END IF;
  IF NEW.state NOT IN ('APPROVED', 'REJECTED') OR NEW.approved_by IS NULL THEN
    RAISE EXCEPTION 'a proposed bundle change is decided to approved or rejected, by someone' USING ERRCODE = '23514';
  END IF;
  NEW.decided_at := pg_catalog.transaction_timestamp();

  SELECT EXISTS (
           SELECT 1
             FROM public.staff_identity AS decider
             JOIN public.role_bundle_grant AS g ON g.bundle_id = decider.role_bundle_id
            WHERE decider.id = NEW.approved_by AND g.permission_key = 'permission.bundle.approve' AND g.tier = 'P')
    INTO decider_is_p;
  IF NEW.approved_by = OLD.proposed_by AND decider_is_p IS NOT TRUE THEN
    RAISE EXCEPTION 'a bundle change is decided by someone other than its proposer, unless the deciding grant is at tier P'
      USING ERRCODE = '23514', CONSTRAINT = 'bundle_change_decider_is_not_proposer';
  END IF;
  SELECT coalesce(bool_or(b.privileged), false) INTO touches_privileged FROM public.role_bundle AS b WHERE b.id IN (OLD.from_role_bundle_id, OLD.to_role_bundle_id);
  IF touches_privileged AND decider_is_p IS NOT TRUE THEN
    RAISE EXCEPTION 'a bundle change that touches a privileged bundle is decided at tier P' USING ERRCODE = '42501';
  END IF;
  -- A role that needs an authenticator is approved only for a person who holds a proven one, for the login that decides (a staff context under the key of the approval, which has locked the person). A refusal assigns nothing and is never asked.
  IF NEW.state = 'APPROVED' AND melarc.principal_type() = 'STAFF' THEN
    SELECT coalesce(b.privileged, false) INTO to_privileged FROM public.role_bundle AS b WHERE b.id = OLD.to_role_bundle_id;
    IF to_privileged AND NOT melarc.staff_has_active_factor(OLD.staff_identity_id) THEN
      RAISE EXCEPTION 'a role that needs an authenticator is approved only for a person who holds a proven one'
        USING ERRCODE = '23514', CONSTRAINT = 'bundle_change_privileged_needs_authenticator';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint

-- THE HISTORY OF A PERSON'S BUNDLE CHANGES (0168), restated: the reason's words are the catalogue's, always. The join is no longer an outer one with the stored code as the fallback: a change refers to a row of the catalogue (the foreign key above), which is never removed under it and is read whether or not it is still active,
-- so there is no row without words and no text a person typed in an answer. Nothing else changes (same signature, columns, guard, owner and grants).
CREATE OR REPLACE FUNCTION melarc.staff_bundle_changes(p_identity uuid, p_change uuid DEFAULT NULL)
RETURNS TABLE (
  id uuid,
  staff_identity_id uuid,
  from_role_bundle_id uuid,
  from_role_bundle_name text,
  to_role_bundle_id uuid,
  to_role_bundle_name text,
  state text,
  proposed_by uuid,
  proposed_by_name text,
  approved_by uuid,
  approved_by_name text,
  reason_code text,
  reason_label text,
  proposed_at timestamptz,
  decided_at timestamptz
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  changes jsonb;
  names jsonb;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('staff.read', 'permission.bundle.assign', 'permission.bundle.approve') THEN
    RAISE EXCEPTION 'the bundle changes of a person are read by the holders of staff.read and by the two acts that write them, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF p_identity IS NULL THEN
    RAISE EXCEPTION 'the bundle changes are asked for one staff identity' USING ERRCODE = '22023';
  END IF;
  -- As the caller: the changes of the person the caller's scope shows, newest first, with the bundles' names and the reason's label.
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(x) ORDER BY x.proposed_at DESC, x.id), '[]'::jsonb) INTO changes
    FROM (
      SELECT c.id, c.staff_identity_id, c.from_role_bundle_id, fb.name AS from_role_bundle_name, c.to_role_bundle_id, tb.name AS to_role_bundle_name,
             c.state, c.proposed_by, c.approved_by, c.reason_code, rc.label AS reason_label, c.proposed_at, c.decided_at
        FROM public.bundle_change AS c
        JOIN public.role_bundle AS fb ON fb.id = c.from_role_bundle_id
        JOIN public.role_bundle AS tb ON tb.id = c.to_role_bundle_id
        JOIN public.reason_code AS rc ON rc.code = c.reason_code
       WHERE c.staff_identity_id = p_identity AND (p_change IS NULL OR c.id = p_change)
    ) AS x;
  -- As the system, for the one statement that reads the names of the officers those changes name and no other column of the identity (the capability of 0106).
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'receiving_names', true);
  SELECT coalesce(pg_catalog.jsonb_object_agg(t.id::text, t.full_name), '{}'::jsonb) INTO names
    FROM public.staff_identity AS t
   WHERE t.id IN (
     SELECT (e ->> 'proposed_by')::uuid FROM pg_catalog.jsonb_array_elements(changes) AS e
     UNION
     SELECT (e ->> 'approved_by')::uuid FROM pg_catalog.jsonb_array_elements(changes) AS e WHERE e ->> 'approved_by' IS NOT NULL);
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY
    SELECT (e ->> 'id')::uuid, (e ->> 'staff_identity_id')::uuid, (e ->> 'from_role_bundle_id')::uuid, e ->> 'from_role_bundle_name',
           (e ->> 'to_role_bundle_id')::uuid, e ->> 'to_role_bundle_name', e ->> 'state',
           (e ->> 'proposed_by')::uuid, names ->> (e ->> 'proposed_by'),
           (e ->> 'approved_by')::uuid, names ->> (e ->> 'approved_by'),
           e ->> 'reason_code', e ->> 'reason_label', (e ->> 'proposed_at')::timestamptz, (e ->> 'decided_at')::timestamptz
      FROM pg_catalog.jsonb_array_elements(changes) WITH ORDINALITY AS t(e, n)
     ORDER BY t.n;
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.staff_bundle_changes(uuid, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.staff_bundle_changes(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.staff_bundle_changes(uuid, uuid) TO melarc_api_runtime;
