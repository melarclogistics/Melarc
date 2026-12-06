-- S9.5 (SLICE-009, Milestone A; domain-model.md sections 3.4, 6.8 and 29.7; the owner's review of 4 December 2026, finding 2), forward-only: nothing an earlier migration created is amended. Applied as melarc_migration_elevated.
--
-- THE RULE, IN BOTH DIRECTIONS. A phone number belongs to one kind of person: a rider (not `REJECTED`) or an ad-hoc sender, never both (section 30). Until now the rule was written and only half built: the sender's insert did not look at the
-- riders, and a rider's creation did not exist. It is held here **by the database, for every writer**, so that the two creation paths (`createRiderIdentity` and a pickup booking that names a new ad-hoc sender) and any other writer meet the
-- same answer, by the same comparison of the same canonical number: both columns hold E.164 by their own CHECK (`rider_identity_phone_shape`, `ad_hoc_sender_phone_e164`), the booking path normalises before it writes, and the number a person
-- typed is kept beside it (`phone_as_entered`) and never compared.
--
-- CONCURRENCY. Two transactions that each see the number free and each insert it into one table would both commit, so each trigger first takes a **transaction-scoped advisory lock keyed on the number** (the pattern of migration 0102, which
-- serialises the records of one owner), held to the end of the transaction. The second writer waits for the first to commit or roll back and then asks, in a statement of its own (read committed: a new snapshot), the table the first wrote
-- to. The two directions take the same lock, so a rider and a sender created at the same moment for one number are made one at a time and the second is refused. The key is a text of a namespace of its own hashed by `hashtextextended`,
-- as 0102's is, and the lock is never taken by anything that does not write a number.
--
-- THE REFUSAL is `23514` with `reason=VALIDATION_FAILED` and `rule=phone_is_a_sender` (a rider's number that a sender holds) or `rule=phone_is_a_rider` (a sender's number that a rider that is not `REJECTED` holds), which the application
-- reads with `guardReasonIn` and `guardRuleIn` and answers as `VALIDATION_FAILED` on the field that named the number. A `REJECTED` rider holds no number: it is released (state-machines.md section 27).
--
-- WHOSE EYES. The writer of a rider cannot read the senders, and the writer of a sender cannot read the riders (each table's policies name their own keys), and neither should: the question is one boolean. Each trigger is a function that runs
-- as the table owner and asks the other table, as the system, under a capability of its own, `identity_phone_check`, for the one statement that reads whether the number is held and no column of any row. The policies that admit the capability
-- name the owner too, so a statement of any other login that asserts the label reaches no row (the pattern of 0145 and 0106). No application context is opened under the capability, and no login may execute the functions.

CREATE POLICY "ad_hoc_sender_phone_check_read" ON "ad_hoc_sender" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'identity_phone_check' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "rider_identity_phone_check_read" ON "rider_identity" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'identity_phone_check' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint

-- A rider's number: not a sender's. A rejected application holds no number, and a write that moves neither the number nor the rejection leaves the rule nothing to judge (and takes no lock).
CREATE FUNCTION melarc.rider_identity_phone_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  held boolean;
BEGIN
  IF NEW.status = 'REJECTED' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.phone = OLD.phone AND OLD.status <> 'REJECTED' THEN
      RETURN NEW;
    END IF;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('melarc.identity.phone:' || NEW.phone, 0));
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'identity_phone_check', true);
  SELECT EXISTS (SELECT 1 FROM public.ad_hoc_sender AS s WHERE s.phone = NEW.phone) INTO held;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF held THEN
    RAISE EXCEPTION 'a phone number a sender holds is not a rider''s'
      USING ERRCODE = '23514', CONSTRAINT = 'identity_phone_one_holder', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=phone_is_a_sender';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.rider_identity_phone_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_identity_phone_guard() FROM PUBLIC;
--> statement-breakpoint
-- Nobody executes a trigger function: the owner alone is named, as the deferred checks of 0090 and 0103 name it, so that the function is no door of any login.
GRANT EXECUTE ON FUNCTION melarc.rider_identity_phone_guard() TO melarc_owner;
--> statement-breakpoint
CREATE TRIGGER "rider_identity_phone" BEFORE INSERT OR UPDATE OF "phone", "status" ON "rider_identity"
  FOR EACH ROW EXECUTE FUNCTION melarc.rider_identity_phone_guard();
--> statement-breakpoint

-- A sender's number: not a rider's that is not rejected. The booking inserts a sender with `ON CONFLICT (phone) DO NOTHING`; a BEFORE trigger fires before the conflict is looked for, so the number is judged, and the lock taken, for the
-- sender that already exists too, which is the answer the rule wants (that number can no longer be a rider's, because the creation of a rider refuses a sender's).
CREATE FUNCTION melarc.ad_hoc_sender_phone_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  held boolean;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.phone = OLD.phone THEN
      RETURN NEW;
    END IF;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('melarc.identity.phone:' || NEW.phone, 0));
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'identity_phone_check', true);
  SELECT EXISTS (SELECT 1 FROM public.rider_identity AS r WHERE r.phone = NEW.phone AND r.status <> 'REJECTED') INTO held;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF held THEN
    RAISE EXCEPTION 'a phone number a rider holds is not a sender''s'
      USING ERRCODE = '23514', CONSTRAINT = 'identity_phone_one_holder', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=phone_is_a_rider';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.ad_hoc_sender_phone_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.ad_hoc_sender_phone_guard() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.ad_hoc_sender_phone_guard() TO melarc_owner;
--> statement-breakpoint
CREATE TRIGGER "ad_hoc_sender_phone" BEFORE INSERT OR UPDATE OF "phone" ON "ad_hoc_sender"
  FOR EACH ROW EXECUTE FUNCTION melarc.ad_hoc_sender_phone_guard();
