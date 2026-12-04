-- S8.7 (SLICE-008, Milestone A; state-machines.md section 24; permissions.md section 6, the Product Owner's decision of 25 October 2026), forward-only: nothing an earlier migration created is amended. The CHECK of 0034 that
-- this replaces is dropped, and a trigger of its own takes its place, on the pattern and with the reasoning of migration 0032 for a staff identity. Applied as melarc_migration_elevated.
--
-- THE RULE. `vendor_organization_checker_is_not_maker` (0034) said, as a CHECK, that a decided organisation's decider is never its maker unless the maker is the reserved system actor (the fixture). A CHECK sees only the
-- row; the rule the Product Owner decided needs a fact outside it: whether the maker holds `vendor.organization.approve` at tier P, the tier of a Platform Admin (permissions.md section 5). Tier is a property of the
-- grant, never of a bundle's name, so the rule reads the maker's bundle's grant: a decided row whose decider is its maker is accepted only if the maker's bundle carries a grant of `vendor.organization.approve` at
-- tier P, or the maker is the reserved system actor. Otherwise the write is refused with `23514` and the constraint name of 0034, so that nothing that reads the name changes. The maker must be a staff identity
-- the table can find: one it cannot find is no Platform Admin, so the rule fails closed. An Ops Staff maker holds no approval at all, and is refused here as a Senior Ops maker is (at the API an Ops Staff creator is
-- `PERMISSION_DENIED` before this rule is asked).
--
-- WHEN. The decision is written once, with the move out of pending (migration 0137's guard holds that), so the rule is asked when the decider is written: an INSERT of a decided row, or an UPDATE that changes
-- `decided_by`; not on every later update of the row (a suspension keeps the decider).
--
-- WHOSE EYES. The trigger runs as the writer, under that writer's row-level security: the approving staff member reads their own identity (they are the maker) and the grant tables are readable by staff. It adds no
-- privilege and no capability. The application states the same rule first, from the tier of the grant that authorizes the request, and this is the backstop for every other writer.
--
-- ORDER. It is an AFTER trigger, so that it refuses where the CHECK it replaces refused: after the BEFORE triggers (the machine of 0137), the writer's policies and the table's other CHECK constraints. A write a policy
-- refuses is still refused by the policy (`42501`) and a move the machine does not make by the machine (`23514`); only a row that passes all of those meets this rule.

ALTER TABLE "vendor_organization" DROP CONSTRAINT "vendor_organization_checker_is_not_maker";
--> statement-breakpoint
CREATE FUNCTION melarc.vendor_organization_checker_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.decided_by IS NULL OR NEW.decided_by <> NEW.created_by OR NEW.created_by = melarc.reserved_system_actor_id() THEN
    RETURN NEW;
  END IF;
  -- A decider that is already the recorded one is not written again.
  IF TG_OP = 'UPDATE' THEN
    IF NEW.decided_by IS NOT DISTINCT FROM OLD.decided_by THEN
      RETURN NEW;
    END IF;
  END IF;
  IF NOT EXISTS (
       SELECT 1
         FROM public.staff_identity AS maker
         JOIN public.role_bundle_grant AS g ON g.bundle_id = maker.role_bundle_id
        WHERE maker.id = NEW.created_by
          AND g.permission_key = 'vendor.organization.approve'
          AND g.tier = 'P') THEN
    RAISE EXCEPTION 'a vendor organisation is decided by someone other than its maker, unless the maker is a Platform Admin'
      USING ERRCODE = '23514', CONSTRAINT = 'vendor_organization_checker_is_not_maker';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.vendor_organization_checker_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.vendor_organization_checker_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "vendor_organization_transition_checker" AFTER INSERT OR UPDATE ON "vendor_organization"
  FOR EACH ROW EXECUTE FUNCTION melarc.vendor_organization_checker_guard();
