-- NOT APPLIED
-- Read-only verification for LENDER-MTH-ACCOUNTS-001.
-- Do not run against production or any hosted database.
-- Expected today on hidcrbexurginnuqgipx: workspace_table_absent is true.
-- This draft does not create public.my_lending_workspaces.

SELECT to_regclass('public.my_lending_workspaces') IS NULL AS workspace_table_absent;
