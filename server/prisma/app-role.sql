-- Optional, for production. Run once as the database owner, after "npm run db:deploy":
--   psql "$OWNER_DATABASE_URL" -v ON_ERROR_STOP=1 -f prisma/app-role.sql
-- then: ALTER ROLE teamlink_app PASSWORD '...'; and use that login in DATABASE_URL.
-- Keep the owner login for migrations only. The portal then cannot switch off its own triggers.
CREATE ROLE teamlink_app LOGIN;
GRANT USAGE ON SCHEMA public TO teamlink_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO teamlink_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO teamlink_app;
REVOKE UPDATE, DELETE ON "AuditLog", "CommissionEntry", "StageEvent" FROM teamlink_app;
REVOKE ALL ON "_prisma_migrations" FROM teamlink_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO teamlink_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO teamlink_app;
