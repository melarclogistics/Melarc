-- S1 STAGE 5, 1b (D-CL3; OB-S1-43, OB-S1-55): A RIDER WHO HAS HANDED A RUN'S CUSTODY AWAY STARTS NO NEW WORK AT ITS STOPS. Hand-written: the schema does not change.
--
--   * The rider's acts at a stop (the arrival, under pickup.run.execute; the count and the staging of its photos, under pickup.collection.confirm; the failure, under
--     pickup.failure.report) are refused to a rider who no longer holds the run's custody, which the acts ask the custody port (RunCustody.holderOf, melarc.run_custody_holder).
--   * That function reads the custody handovers through the caller's own row-level security, and a rider reads only the handovers it is a party to: a transfer out of a
--     holder is always one it is a party to, so what it reads is enough to know whether it holds the run. Until now the rider read them under the acceptance, the custody
--     read and the failure (0072) only, so under the arrival and the count it would have read no handover and been told that it still held the run. The rider's arm of the
--     read is given those two keys, and nothing else changes: the staff's arm is 0178's.
-- The staff's read of the custody handovers and the rider's, restated from its last definition (0178) with the arrival's and the count's keys in the rider's arm.
ALTER POLICY "run_custody_handover_read" ON "run_custody_handover" USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') IN ('fleet.custody.read', 'fleet.custody.initiate', 'fleet.custody.accept', 'pickup.stop.skip', 'pickup.request.cancel', 'pickup.read') AND (melarc.hub_scope_mode() = 'ALL' OR "run_custody_handover"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    WHEN 'RIDER' THEN coalesce(current_setting('melarc.authorization_key', true), '') IN ('fleet.custody.read', 'fleet.custody.accept', 'pickup.failure.report', 'pickup.run.execute', 'pickup.collection.confirm') AND ("run_custody_handover"."from_rider_id" = melarc.current_rider_id() OR "run_custody_handover"."to_rider_id" = melarc.current_rider_id())
    ELSE false
  END
);
