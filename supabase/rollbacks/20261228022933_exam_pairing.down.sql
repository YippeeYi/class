-- Stop new exams and submissions. Retain the grade versions and existing papers.
revoke execute on function public.class_exam from anon,authenticated;
revoke execute on function public.manage_exam_bank from service_role;
do $$
begin
  if exists(select from pg_extension where extname='pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname='class-archive-exam';
  end if;
end $$;
notify pgrst,'reload schema';
