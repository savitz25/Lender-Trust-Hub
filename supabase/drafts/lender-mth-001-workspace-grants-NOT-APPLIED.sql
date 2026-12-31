-- NOT APPLIED
-- LENDER-MTH-ACCOUNTS-001 grant draft for public.my_lending_workspaces.
-- Do not run against production or any hosted database.
-- The table is absent on Lender prod hidcrbexurginnuqgipx.
-- This draft does not create the table. If the table is absent, it does nothing.

DO $$
BEGIN
  IF to_regclass('public.my_lending_workspaces') IS NULL THEN
    RAISE NOTICE 'my_lending_workspaces is absent; grant draft no-op';
    RETURN;
  END IF;

  EXECUTE 'REVOKE ALL ON TABLE public.my_lending_workspaces FROM anon';
  EXECUTE 'REVOKE ALL ON TABLE public.my_lending_workspaces FROM authenticated';
  EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.my_lending_workspaces TO authenticated';
END $$;
