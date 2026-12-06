-- SLICE-009, Milestone B, S9.17: the correction of the Product Owner's review of 5 December 2026 to what a rider's standing tells Ops about the runs it leaves behind (contract 5.136.0; state-machines.md sections 4 and 4.1; D-09-06). 0162 answered one boolean, "the rider holds a run in progress", so an officer was told that a run needed
-- them and had to find it among every run of the hub. This answers WHICH runs, and adds the case that was missed: **a run that was dispatched and has not started when its assigned rider can no longer start it**. Forward-only: nothing an earlier migration created is changed.
--
-- WHICH RUNS. Two sets, both read for the one rider the caller's own read shows, and both bounded (a rider is named at most eleven, so that the caller can tell ten from more):
--   * a run that is `DISPATCHED` (it has not started) and assigned to a rider who is **not active** (made inactive, made temporarily unavailable, suspended or offboarded): the rider cannot start it, and a dispatched run is not given to another rider (state-machines.md section 4: "the way out is to cancel it and plan its requests again; the reassignment before the start that a breakdown needs is
--     SLICE-011's"). An active rider's dispatched run is the rider's to start, and is not named.
--   * a run that is `IN_PROGRESS` whose **custody the rider holds** (`melarc.run_custody_holder`, 0067: the assigned rider until a handover of the run is completed and then the receiver of the latest completed one), with whether the run is assigned to the rider or was handed to them.
-- A status moves nothing of either: this reads and returns, and no run, stop or custody is written.
--
-- WHO IS TOLD. The function answers the references (the run, its state, its hub, its day, whether it is assigned to the rider) to the officers who read, make, decide and stand riders, as 0162's does; **the application then names a run only to a reader whose own grant of `pickup.read` reaches the run's hub** (the rider's record is read by officers who do not read runs, and a run's existence is not
-- theirs to be told). The capability that reads the runs is the one 0162 made (`rider_standing_check`), for the owner alone; it now also reads the runs that are `DISPATCHED`.
CREATE POLICY "pickup_manifest_standing_runs_read" ON "pickup_manifest" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'rider_standing_check' AND current_user = 'melarc_owner' AND state = 'DISPATCHED'
    ELSE false
  END
);
--> statement-breakpoint
CREATE FUNCTION melarc.rider_standing_runs(p_rider_id uuid)
RETURNS TABLE (manifest_id uuid, run_state text, hub_id uuid, service_date text, assigned_to_rider boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  rider_status text;
BEGIN
  IF previous_type <> 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN (
          'dispatch.read', 'staff.identity.create', 'staff.identity.approve',
          'staff.rider_availability.set', 'staff.suspension.create', 'staff.suspension.lift', 'staff.identity.offboard') THEN
    RAISE EXCEPTION 'the runs a rider’s standing leaves are read by the officers who read, make, decide and stand riders, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF p_rider_id IS NULL THEN
    RAISE EXCEPTION 'the answer is asked for one rider' USING ERRCODE = '22023';
  END IF;
  -- As the caller: the rider must be one the caller's own read shows (one that is not shown is answered as one that has no run).
  SELECT r.status INTO rider_status FROM public.rider_identity AS r WHERE r.id = p_rider_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  -- As the system, for the one statement that reads the runs and their completed handovers.
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'rider_standing_check', true);
  RETURN QUERY
    SELECT m.id, m.state, m.responsible_hub_id, m.service_date::text, (m.assigned_rider_id = p_rider_id)
      FROM public.pickup_manifest AS m
     WHERE (m.state = 'DISPATCHED'
            AND m.assigned_rider_id = p_rider_id
            AND rider_status IN ('INACTIVE', 'TEMPORARILY_UNAVAILABLE', 'SUSPENDED', 'OFFBOARDED'))
        OR (m.state = 'IN_PROGRESS'
            AND (m.assigned_rider_id = p_rider_id
                 OR EXISTS (SELECT 1 FROM public.run_custody_handover AS h WHERE h.manifest_id = m.id AND h.state = 'COMPLETED' AND h.to_rider_id = p_rider_id))
            AND melarc.run_custody_holder(m.id) = p_rider_id)
     ORDER BY m.service_date, m.id
     LIMIT 11;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.rider_standing_runs(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_standing_runs(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.rider_standing_runs(uuid) TO melarc_api_runtime;
