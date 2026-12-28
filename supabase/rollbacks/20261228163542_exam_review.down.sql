-- A legacy RPC cannot enforce existing review/deletion locks. Fail closed and keep all data.
revoke execute on function public.class_exam(text,uuid,jsonb) from public,anon,authenticated;
notify pgrst,'reload schema';
