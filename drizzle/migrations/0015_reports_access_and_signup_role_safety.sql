DROP POLICY IF EXISTS "Team members with a role can read" ON public.reports;
CREATE POLICY "Team members with a role can read" ON public.reports
  FOR SELECT TO authenticated
  USING (
    (SELECT public.has_module_access('reports'))
    AND (SELECT public.has_any_role((SELECT auth.uid()), ARRAY['admin','manager','analyst','viewer']::public.app_role[]))
  );

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_base text;
  v_username text;
  v_seq int := 0;
BEGIN
  v_base := lower(regexp_replace(
    coalesce(
      nullif(new.raw_user_meta_data->>'username', ''),
      nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
      'user'
    ),
    '[^a-z0-9._-]', '', 'g'
  ));
  IF v_base IS NULL OR v_base = '' THEN
    v_base := 'user';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('public.handle_new_user.username'));
  v_username := v_base;
  WHILE EXISTS (SELECT 1 FROM public.profiles WHERE username = v_username) LOOP
    v_seq := v_seq + 1;
    v_username := v_base || v_seq::text;
  END LOOP;

  INSERT INTO public.profiles (id, full_name, email, avatar_url, username)
  VALUES (
    new.id,
    coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name', split_part(new.email, '@', 1)),
    new.email,
    new.raw_user_meta_data->>'avatar_url',
    v_username
  )
  ON CONFLICT (id) DO NOTHING;

  -- Public sign-ups are never promoted to administrator based on signup order.
  INSERT INTO public.user_roles (user_id, role)
  VALUES (new.id, 'viewer')
  ON CONFLICT DO NOTHING;

  RETURN new;
END;
$function$;

NOTIFY pgrst, 'reload schema';