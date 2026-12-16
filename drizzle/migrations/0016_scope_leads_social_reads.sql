DROP POLICY IF EXISTS "Staff roles can read leads" ON public.leads;
CREATE POLICY "Staff roles can read leads" ON public.leads
  FOR SELECT TO authenticated
  USING (
    (SELECT public.has_module_access('crm'))
    AND (SELECT public.has_any_role((SELECT auth.uid()), ARRAY['admin','manager','analyst']::public.app_role[]))
  );

DROP POLICY IF EXISTS "Team members with a role can read" ON public.social_posts;
CREATE POLICY "Team members with a role can read" ON public.social_posts
  FOR SELECT TO authenticated
  USING (
    (SELECT public.has_module_access('social'))
    AND (SELECT public.has_any_role((SELECT auth.uid()), ARRAY['admin','manager','analyst','viewer']::public.app_role[]))
  );

NOTIFY pgrst, 'reload schema';