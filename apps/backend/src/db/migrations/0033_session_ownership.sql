-- Claims freeze the bytes the user authorized for removal. A legacy NULL claim
-- cannot authorize destroying a file discovered after a restart.
ALTER TABLE threads ADD COLUMN deletion_files TEXT;
ALTER TABLE thread_cleanup ADD COLUMN deletion_files TEXT;
-- Verify a published copy even if the private link already disappeared.
ALTER TABLE copy_publications ADD COLUMN proof TEXT;
