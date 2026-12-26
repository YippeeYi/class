-- Protective rollback. Keep all submissions, moderation history and private recovery access.
revoke execute on function public.get_class_annotations,public.submit_class_annotation from public,anon,authenticated;
notify pgrst,'reload schema';
