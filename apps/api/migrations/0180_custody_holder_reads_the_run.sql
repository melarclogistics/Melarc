-- S1 STAGE 5, 1b (OB-S1-87; the Product Owner's decision of 8 December 2026, "b"): THE RIDER WHO HOLDS A RUN'S PARCELS BY AN ACCEPTED CUSTODY HANDOVER READS THE RUN
-- AS THE RIDER IT IS ASSIGNED TO READS IT. Hand-written: the schema does not change.
--
--   * Until now the receiver was shown the run and its stops under the accepting key alone (0067) and under the hub handover's (0092), each for its one act, and by no
--     read operation, so a real client of that rider could not read the run's ETag that the hub handover takes as If-Match. It now reads them under pickup.read, the key of
--     getPickupManifest, getPickupStop and listPickupManifests, exactly as the assigned rider does: the same rows, the same closed projection, the door details of each stop
--     (pickup_summary: the sender, the place, the phone) included.
--   * From the acceptance, and while it holds the parcels: melarc.custody_holder_stands is the second half of melarc.receiver_stands (0067), its handover is the latest
--     completed one of the run. A rider named on a handover still pending reads nothing of the run yet, and one who has handed the parcels on, to a rider or to the hub,
--     reads nothing of it again. A completed run stays readable to the rider who held its parcels when it was completed, as it does to the rider it was assigned to.
--   * Under pickup.read alone. Under every other key nothing changes: the receiver works none of the run's stops (custody only, D-CL3, 0179), and an act it attempts at
--     a stop is still answered as work that is not its own.
--   * The function reads the custody handovers through the caller's own row-level security, and a rider reads only the handovers it is a party to: a transfer out of a
--     holder is always one it is a party to, so what it reads is enough to know whether it holds the run. The rider's arm of that read is given pickup.read for it. The
--     function is not inlined (a SET clause stops that) and, as receiver_stands is, it is granted to every role that reads the run, since a policy's functions need
--     EXECUTE for every role that reads its table whether or not the policy's branch is the one that runs (the notification worker holds no privilege on the custody table).
CREATE FUNCTION melarc.custody_holder_stands(p_manifest uuid) RETURNS boolean LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.run_custody_handover h
     WHERE h.manifest_id = p_manifest AND h.to_rider_id = melarc.current_rider_id() AND h.state = 'COMPLETED'
       AND NOT EXISTS (
         SELECT 1 FROM public.run_custody_handover later
          WHERE later.manifest_id = h.manifest_id AND later.state = 'COMPLETED'
            AND (later.resolved_at, later.id) > (h.resolved_at, h.id))
  )
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.custody_holder_stands(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.custody_holder_stands(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.custody_holder_stands(uuid) TO melarc_api_runtime, melarc_worker_cap_notification;
--> statement-breakpoint
-- The run and its stops, read by the rider who holds the parcels under the key of the reads.
CREATE POLICY "pickup_manifest_custody_holder_read" ON "pickup_manifest" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'RIDER' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'pickup.read' AND melarc.custody_holder_stands("pickup_manifest"."id")
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "pickup_stop_custody_holder_read" ON "pickup_stop" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'RIDER' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'pickup.read' AND melarc.custody_holder_stands("pickup_stop"."pickup_manifest_id")
    ELSE false
  END
);
--> statement-breakpoint
-- The staff's read of the custody handovers and the rider's, restated from its last definition (0179) with the key of the reads in the rider's arm.
ALTER POLICY "run_custody_handover_read" ON "run_custody_handover" USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') IN ('fleet.custody.read', 'fleet.custody.initiate', 'fleet.custody.accept', 'pickup.stop.skip', 'pickup.request.cancel', 'pickup.read') AND (melarc.hub_scope_mode() = 'ALL' OR "run_custody_handover"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    WHEN 'RIDER' THEN coalesce(current_setting('melarc.authorization_key', true), '') IN ('fleet.custody.read', 'fleet.custody.accept', 'pickup.failure.report', 'pickup.run.execute', 'pickup.collection.confirm', 'pickup.read') AND ("run_custody_handover"."from_rider_id" = melarc.current_rider_id() OR "run_custody_handover"."to_rider_id" = melarc.current_rider_id())
    ELSE false
  END
);
