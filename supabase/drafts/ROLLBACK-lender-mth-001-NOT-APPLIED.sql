-- NOT APPLIED
-- ROLLBACK draft for LENDER-MTH-ACCOUNTS-001 grants.
-- Do not run against production or any hosted database.
-- Does not drop public.my_lending_workspaces and does not create it.
-- When the table is absent, this draft does nothing.

DO $$
BEGIN
  IF to_regclass('public.my_lending_workspaces') IS NULL THEN
    RAISE NOTICE 'my_lending_workspaces is absent; rollback draft no-op';
    RETURN;
  END IF;

  EXECUTE 'REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLE public.my_lending_workspaces FROM authenticated';
  EXECUTE 'REVOKE ALL ON TABLE public.my_lending_workspaces FROM anon';
END $$;
