-- SLICE-002, task A3 (the Product Owner's decisions of 7 December 2026; domain-model.md section 3.9, "Three reasons with one route"): the three recipient-contact codes he added, PHONE_SWITCHED_OFF,
-- NOT_REACHABLE and WENT_TO_VOICEMAIL, reach a database that was seeded before them, in a file of its own that may be repeated, as migration 0171 does for the first five. Applied as
-- melarc_migration_elevated, a member of melarc_owner (MIGRATION_AND_SEEDING.md section 5.1). Forward of 0174; nothing earlier is edited.
--
-- Only a database the reference seed has filled gets them (the seed refuses a database that holds a row, so one seeded earlier can never be seeded again), once, under the seed capability. A database
-- that has not been seeded gets them from the seed (tools/seed/workflow-reasons.ts), which writes the same rows; this does nothing there, and nothing when run again. Each says what the call gave when
-- it did not get through (the network's word that the phone is switched off or cannot be reached, or the voicemail), is offered at all three checkpoints (PRE_DISPATCH, NEXT_STOP, DOORSTEP), is the
-- customer's side, and asks for no note, photo, contact attempt, approval, Ops review or escalation; none consumes a delivery attempt (a contact failure is no physical attempt). The labels are the
-- Product Owner's words. What follows the reason (the parcel held at the hub until Ops resolves it, the Vendor told) is the work of the operations that record and dispatch, not a column of the reason.
DO $phone_unreachable_reasons$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'seed', true);
  IF EXISTS (SELECT 1 FROM public.reason_code) THEN
    INSERT INTO public.reason_code (
      code, domain, valid_checkpoints, label, requires_note, requires_photo, requires_contact_attempt, requires_approval,
      attribution, consumes_delivery_attempt, requires_ops_review, requires_escalation, active, permitted_operations
    )
    SELECT v.code, v.domain, v.valid_checkpoints, v.label, v.requires_note, v.requires_photo, v.requires_contact_attempt,
           v.requires_approval, v.attribution, v.consumes_delivery_attempt, v.requires_ops_review, v.requires_escalation,
           v.active, v.permitted_operations
      FROM (VALUES
      ('PHONE_SWITCHED_OFF', 'RECIPIENT_CONTACT', ARRAY['PRE_DISPATCH', 'NEXT_STOP', 'DOORSTEP']::text[], 'Phone switched off', false, false, false, false, 'CUSTOMER', false, false, false, true, NULL::text[]),
      ('NOT_REACHABLE', 'RECIPIENT_CONTACT', ARRAY['PRE_DISPATCH', 'NEXT_STOP', 'DOORSTEP']::text[], 'Not reachable', false, false, false, false, 'CUSTOMER', false, false, false, true, NULL::text[]),
      ('WENT_TO_VOICEMAIL', 'RECIPIENT_CONTACT', ARRAY['PRE_DISPATCH', 'NEXT_STOP', 'DOORSTEP']::text[], 'Went to voicemail', false, false, false, false, 'CUSTOMER', false, false, false, true, NULL::text[])
      ) AS v(
        code, domain, valid_checkpoints, label, requires_note, requires_photo, requires_contact_attempt, requires_approval,
        attribution, consumes_delivery_attempt, requires_ops_review, requires_escalation, active, permitted_operations
      )
     WHERE NOT EXISTS (SELECT 1 FROM public.reason_code AS held WHERE held.code = v.code);
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$phone_unreachable_reasons$;
