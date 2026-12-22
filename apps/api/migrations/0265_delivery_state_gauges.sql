-- THE FOUR STATE GAUGES OF THE DELIVERY DAY (SLICE-002, the owner's decision 6 of 22 December 2026; architecture/OBSERVABILITY_AND_RECOVERY.md section 4.3h, which proposed them on the pattern of the session standing check,
-- migration 0181). Applied as melarc_migration_elevated, a member of melarc_owner (MIGRATION_AND_SEEDING.md section 5.1). It is a NEW migration: nothing earlier is edited. It changes no table, adds no column, no setting, no
-- policy and no permission, and writes no row.
--
-- The alerts of section 3.2 read EVENTS: a counter is the memory of one process, an alert looks at a window of fifteen minutes, and a restart gives every counter back at zero. A parcel held, a load approved and never received,
-- a report left open and a parcel held as not recovered are STATES: each stays in the database until an act ends it, whatever an alert or a restart did. A cleared alert and a counter that reads zero say that nothing new happened
-- lately; neither says that nothing is outstanding, and for a parcel that is missing the difference is its custody.
--
--   1. ONE function (melarc.delivery_cases_outstanding), executable by the capability role melarc_worker_cap_delivery_state_gauges alone, which the worker's login inherits. The role is provisioned outside the migrations
--      (db:bootstrap on a developer's machine; the operator's step before db:migrate elsewhere: MIGRATION_AND_SEEDING.md section 5.1) and holds no privilege on any table. The function runs as the owner, is STABLE (PL/pgSQL
--      refuses a write in a function that is not volatile), answers its own capability and nobody else (SQLSTATE 42501), and returns, for each of four states, THE COUNT, THE AGE IN WHOLE SECONDS OF THE OLDEST CASE THAT CAN BE
--      DATED (null where none can) and THE NUMBER OF CASES THAT CANNOT BE DATED, and nothing of any case: no order, run, hub, person, name, note or place.
--        * HELD: the parcels the holding area lists to an officer, all hubs (melarc.held_parcel_facts over melarc.held_candidates, the one derivation the list and the follow-up use), dated by the day the hold began; a parcel
--          under a physical hold or an open report has no such day, and is counted apart as a case that cannot be dated.
--        * APPROVED_NOT_RECEIVED: the approvals that stand (state APPROVED: the run's receipt moves one to RECEIVED, a withdrawal or a newer approval ends it), dated by the approval; an approval of a day that has ended and that the
--          lane has not yet cancelled is still one.
--        * REPORT_OPEN: the reports of a load whose state is OPEN, dated by the report.
--        * NOT_RECOVERED: the parcels held as missing (an open parcel_hold of the kind MISSING: a recall that held one, or a report resolved as removed and held), dated by the record of the hold.
--   2. NO POLICY IS ADDED, and no table is named by this capability. The function reads as the planning capability reads (it switches to delivery_plan for its own statements, as melarc.list_held_parcels and
--      melarc.hold_extension_offers do), whose policies already name that capability, the owner (the function runs as the owner) and the rows these four counts need. What the worker's login holds is the EXECUTE of this one
--      function, and nothing on any table.
-- The age is measured on the database's own clock at the moment of the read. Nothing releases, returns, charges or moves a parcel on a reading, and no threshold is set here: the alerts, if there are to be any, are the
-- Product Owner's.

-- melarc.delivery_cases_outstanding: the gauges' one read. It answers the delivery state gauges and nobody else (SQLSTATE 42501), takes no lock, and answers four rows.
CREATE FUNCTION melarc.delivery_cases_outstanding()
RETURNS TABLE (out_state text, out_count integer, out_oldest_seconds bigint, out_without_age integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  moment timestamptz := pg_catalog.clock_timestamp();
  held_count integer;
  held_oldest timestamptz;
  held_unknown integer;
  approved_count integer;
  approved_oldest timestamptz;
  open_count integer;
  open_oldest timestamptz;
  lost_count integer;
  lost_oldest timestamptz;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_state_gauges' THEN
    RAISE EXCEPTION 'the cases still outstanding are counted by the delivery state gauges, and by nobody else' USING ERRCODE = '42501';
  END IF;
  -- The cases are read as the planning capability reads them (its policies name the capability, the owner and the rows).
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT pg_catalog.count(*)::integer, pg_catalog.min(f.held_since), (pg_catalog.count(*) FILTER (WHERE f.held_since IS NULL))::integer
    INTO held_count, held_oldest, held_unknown
    FROM melarc.held_parcel_facts(melarc.held_candidates(NULL)) AS f;
  SELECT pg_catalog.count(*)::integer, pg_catalog.min(a.approved_at) INTO approved_count, approved_oldest
    FROM public.delivery_run_approval AS a WHERE a.state = 'APPROVED';
  SELECT pg_catalog.count(*)::integer, pg_catalog.min(d.reported_at) INTO open_count, open_oldest
    FROM public.delivery_load_discrepancy AS d WHERE d.state = 'OPEN';
  SELECT pg_catalog.count(*)::integer, pg_catalog.min(p.recorded_at) INTO lost_count, lost_oldest
    FROM public.parcel_hold AS p WHERE p.kind = 'MISSING' AND p.released_at IS NULL;
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  -- The age of the oldest case, in whole seconds on the database's clock, and null (never zero) where no case can be dated.
  RETURN QUERY VALUES
    ('HELD'::text, held_count, CASE WHEN held_oldest IS NULL THEN NULL::bigint ELSE pg_catalog.floor(GREATEST(0::double precision, pg_catalog.date_part('epoch', moment - held_oldest)))::bigint END, held_unknown),
    ('APPROVED_NOT_RECEIVED'::text, approved_count, CASE WHEN approved_oldest IS NULL THEN NULL::bigint ELSE pg_catalog.floor(GREATEST(0::double precision, pg_catalog.date_part('epoch', moment - approved_oldest)))::bigint END, 0),
    ('REPORT_OPEN'::text, open_count, CASE WHEN open_oldest IS NULL THEN NULL::bigint ELSE pg_catalog.floor(GREATEST(0::double precision, pg_catalog.date_part('epoch', moment - open_oldest)))::bigint END, 0),
    ('NOT_RECOVERED'::text, lost_count, CASE WHEN lost_oldest IS NULL THEN NULL::bigint ELSE pg_catalog.floor(GREATEST(0::double precision, pg_catalog.date_part('epoch', moment - lost_oldest)))::bigint END, 0);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.delivery_cases_outstanding() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.delivery_cases_outstanding() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.delivery_cases_outstanding() TO melarc_worker_cap_delivery_state_gauges;
