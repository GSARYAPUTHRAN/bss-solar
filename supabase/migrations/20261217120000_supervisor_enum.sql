-- ============================================================================
-- BSS Solar — Add the 'supervisor' value to user_role
-- ----------------------------------------------------------------------------
-- A supervisor runs the service desk: every service ticket, with the office's
-- powers inside the ticket module (but never sales, money or deletes).
--
-- Kept in its OWN migration on purpose: PostgreSQL refuses to *use* a newly
-- added enum value inside the transaction that added it ("unsafe use of new
-- value of enum type"). Everything that references 'supervisor' lives in the
-- following migrations, which run in later transactions.
-- ============================================================================

alter type user_role add value if not exists 'supervisor';
