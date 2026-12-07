-- Run only after production approval, a verified backup, and dependency review.
-- RESTRICT stops if a view, foreign key or other external dependency remains.
begin;
set local lock_timeout='5s';
drop table if exists public.class_quotes restrict;
commit;
