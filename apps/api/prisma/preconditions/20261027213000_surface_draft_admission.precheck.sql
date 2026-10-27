-- READ-ONLY pre-deploy precondition for migration 20261027213000_surface_draft_admission (CV2-03c R3).
-- Not a Prisma migration (the applied migration and its checksum stay untouched); run it against the target database
-- BEFORE `prisma migrate deploy` / infra/deploy.sh. It lists one row per problem: ZERO ROWS means the precondition holds.
--
-- Why: the migration's internal preflight only checks that a trigger named products_kind_immutable_trg EXISTS. A trigger
-- that is disabled (tgenabled 'D') or replica-only ('R') passes it, yet the association triggers rely on a parent's kind
-- being immutable. The check below requires the trigger to fire for ordinary writes ('O' origin, or 'A' always), to be the
-- ROW + BEFORE + UPDATE trigger on exactly the column "kind" (tgtype 19, no WHEN clause), and to call the expected function.
-- If it returns a row: STOP, do not deploy; repair needs a separately reviewed forward change (never edit the applied migration).
SELECT 'products_kind_immutable_trg is missing, disabled, replica-only or not a BEFORE UPDATE OF kind row trigger on public.products '
       || 'calling public.products_kind_immutable()' AS problem
 WHERE NOT EXISTS (
   SELECT 1
     FROM pg_trigger t
     JOIN pg_proc p ON p.oid = t.tgfoid
     JOIN pg_namespace n ON n.oid = p.pronamespace
     JOIN pg_attribute a ON a.attrelid = t.tgrelid AND a.attname = 'kind'
    WHERE t.tgrelid = 'public.products'::regclass
      AND t.tgname = 'products_kind_immutable_trg'
      AND NOT t.tgisinternal
      AND t.tgenabled IN ('O', 'A')
      AND t.tgtype = 19            -- ROW (1) + BEFORE (2) + UPDATE (16)
      AND t.tgqual IS NULL
      AND t.tgattr::text = a.attnum::text
      AND p.proname = 'products_kind_immutable'
      AND n.nspname = 'public'
      AND pg_get_function_result(p.oid) = 'trigger'
      AND p.prosrc LIKE '%Product kind cannot be changed%'
 );
