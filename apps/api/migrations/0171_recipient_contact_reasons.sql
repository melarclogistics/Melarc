-- SLICE-002, task A0 (MSC-DEC-409, 25 September 2026; domain-model.md section 3.9, "The `RECIPIENT_CONTACT` contents are seeded"): the five codes of the recipient-contact domain reach a database that was seeded before them.
-- The domain itself, its mandatory and non-empty checkpoints and the table's check on both have been in the table since migration 0003, so this adds only the codes, in a file of its own that may be repeated, as migrations
-- 0061 and 0100 do for the carry-over and over-count reasons. Applied as melarc_migration_elevated, a member of melarc_owner (MIGRATION_AND_SEEDING.md section 5.1). Forward of 0170; nothing earlier is edited.
--
-- The five reasons reach a database that was seeded before them, as migration 0100 does for the over-count reasons: only a database the reference seed has filled gets them (the seed refuses a database that holds a row, so one
-- seeded earlier can never be seeded again), once, under the seed capability. A database that has not been seeded gets them from the seed (tools/seed/workflow-reasons.ts), which writes the same rows; this does nothing there,
-- and nothing when run again. Four are offered at all three checkpoints (PRE_DISPATCH, NEXT_STOP, DOORSTEP) and RECIPIENT_NOT_AT_LOCATION at the door alone, because it asserts presence at the authorised location. The label is
-- the code's own words in sentence case, as for every reason whose document gives none (the Product Owner may replace the copy), except CONTACT_NOT_POSSIBLE_MELARC, whose label the Product Owner worded on 6 December 2026
-- ("Melarc could not make the call"; the code is unchanged). A note is required for RECIPIENT_DECLINED and CONTACT_NOT_POSSIBLE_MELARC, and RECIPIENT_DECLINED
-- is also reviewed by Ops (it routes to the Ops decision queue). None consumes a delivery attempt (a contact failure is no physical attempt), none escalates by being selected, and none asks for a photo, a contact attempt or an approval.
DO $recipient_contact_reasons$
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
      ('NO_ANSWER', 'RECIPIENT_CONTACT', ARRAY['PRE_DISPATCH', 'NEXT_STOP', 'DOORSTEP']::text[], 'No answer', false, false, false, false, 'CUSTOMER', false, false, false, true, NULL::text[]),
      ('NUMBER_INCORRECT', 'RECIPIENT_CONTACT', ARRAY['PRE_DISPATCH', 'NEXT_STOP', 'DOORSTEP']::text[], 'Number incorrect', false, false, false, false, 'EXTERNAL', false, false, false, true, NULL::text[]),
      ('RECIPIENT_DECLINED', 'RECIPIENT_CONTACT', ARRAY['PRE_DISPATCH', 'NEXT_STOP', 'DOORSTEP']::text[], 'Recipient declined', true, false, false, false, 'CUSTOMER', false, true, false, true, NULL::text[]),
      ('RECIPIENT_NOT_AT_LOCATION', 'RECIPIENT_CONTACT', ARRAY['DOORSTEP']::text[], 'Recipient not at location', false, false, false, false, 'CUSTOMER', false, false, false, true, NULL::text[]),
      ('CONTACT_NOT_POSSIBLE_MELARC', 'RECIPIENT_CONTACT', ARRAY['PRE_DISPATCH', 'NEXT_STOP', 'DOORSTEP']::text[], 'Melarc could not make the call', true, false, false, false, 'MELARC', false, false, false, true, NULL::text[])
      ) AS v(
        code, domain, valid_checkpoints, label, requires_note, requires_photo, requires_contact_attempt, requires_approval,
        attribution, consumes_delivery_attempt, requires_ops_review, requires_escalation, active, permitted_operations
      )
     WHERE NOT EXISTS (SELECT 1 FROM public.reason_code AS held WHERE held.code = v.code);
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$recipient_contact_reasons$;
