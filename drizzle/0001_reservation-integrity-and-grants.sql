-- PostgreSQL-only invariants unsupported by Drizzle's schema DSL.
CREATE EXTENSION IF NOT EXISTS btree_gist;
--> statement-breakpoint
ALTER TABLE public.reservation_tables
  ADD CONSTRAINT reservation_tables_no_overlap
  EXCLUDE USING gist (table_id WITH =, occupied_during WITH &&)
  WHERE (released_at IS NULL);
--> statement-breakpoint
-- The deployment must provision dine_app separately with LOGIN and no DDL.
-- No default privileges: each future migration grants only what is required.
GRANT USAGE ON SCHEMA public TO dine_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public."user", public.session, public.account, public.verification, public.operating_hours, public.closures TO dine_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON public.staff_users, public.tables, public.reservations, public.reservation_tables, public.notification_outbox TO dine_app;
--> statement-breakpoint
GRANT SELECT, UPDATE ON public.restaurant_config TO dine_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON public.audit_log, public.notification_attempts TO dine_app;
