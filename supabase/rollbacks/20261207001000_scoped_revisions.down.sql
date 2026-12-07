-- Legacy readers already use get_class_data_version(). Preserve scope isolation and revision monotonicity.
revoke execute on function public.get_class_full_version() from anon,authenticated;
notify pgrst,'reload schema';
