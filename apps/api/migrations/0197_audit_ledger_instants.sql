-- The owner's decision D-CL17 of 5 December 2026 (OB-S1-61; SLICE-001 Stage 5): two properties of the audit ledger. Forward of 0196; nothing earlier is edited. This migration is applied as melarc_migration_elevated, a member of
-- melarc_owner (MIGRATION_AND_SEEDING.md section 5.1). No column, policy or grant changes: one partial unique index and one trigger on audit_event, which stays append-only (0006).
--
-- (1) THE COUNT'S EVENT IS HELD ONCE. A rider with a real record could write the same true `pickup.collection.recorded` event again from direct SQL: every member of the event is bound to the stored record, so nothing false can be written,
-- but the history could be duplicated, because the ledger held no uniqueness for it. The index below (the pattern of 0101, `audit_event_flagged_upload_once`) holds one for a record, for every writer: a second is the unique violation (23505)
-- whoever writes it, the administrator's statement included. The index is partial, so no other event of the record, and no other record's, is touched. A development database that already holds two of these events for one record cannot take
-- the index: the ledger is append-only, so there is nothing to remove, and the migration says so by failing.
CREATE UNIQUE INDEX "audit_event_collection_recorded_once" ON "audit_event" USING btree ("object_id") WHERE "audit_event"."event_code" = 'pickup.collection.recorded';
--> statement-breakpoint
-- (2) THE DATABASE ASSIGNS THE LEDGER'S INSTANTS. `recorded_at` has been the database's clock by default since 0015 (audit.md: "when it was persisted"), but a default an explicit value overrides, and the runtime login holds INSERT: a writer
-- could say when the ledger recorded its own row. The trigger below sets it, whatever the statement says, to the moment the database inserts the row (`clock_timestamp()`, as the default does). `occurred_at` stays the writer's, because a rider's
-- offline act is reported hours late and the past is the writer's to say; **an `occurred_at` in the future is refused** (SQLSTATE 23514), for every writer. The refusal has a tolerance of ONE MINUTE: the application and the database
-- take their instants from two clocks, and an act written a few milliseconds ahead of the database's clock is not a falsehood; a minute is beyond any clock skew between two hosts that keep time and far short of an instant that
-- could be taken for a later day. The tolerance is this migration's own number and is stated in audit.md (section 2): a decision of the owner changes it by a forward migration.
CREATE FUNCTION melarc.audit_event_instants() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  NEW.recorded_at := pg_catalog.clock_timestamp();
  IF NEW.occurred_at > NEW.recorded_at + pg_catalog.make_interval(mins => 1) THEN
    RAISE EXCEPTION 'an audit event cannot have happened in the future: occurred_at is refused' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.audit_event_instants() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.audit_event_instants() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "audit_event_instants" BEFORE INSERT ON "audit_event"
  FOR EACH ROW EXECUTE FUNCTION melarc.audit_event_instants();
