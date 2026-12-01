CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role public.app_role)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles ur
    JOIN public.profiles p ON p.id = ur.user_id
    WHERE ur.user_id = _user_id
      AND ur.role = _role
      AND lower(coalesce(p.account_status, 'active')) = 'active'
  );
$function$;

CREATE OR REPLACE FUNCTION public.has_any_role(_user_id uuid, _roles public.app_role[])
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles ur
    JOIN public.profiles p ON p.id = ur.user_id
    WHERE ur.user_id = _user_id
      AND ur.role = ANY(_roles)
      AND lower(coalesce(p.account_status, 'active')) = 'active'
  );
$function$;

GRANT EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.has_any_role(uuid, public.app_role[]) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.has_module_access(_module text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path TO 'public'
AS $function$
  SELECT CASE
    WHEN (SELECT auth.uid()) IS NULL OR _module IS NULL THEN false
    WHEN (SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role)) THEN true
    WHEN (SELECT auth.jwt() -> 'app_metadata' -> 'modules') IS NULL THEN true
    WHEN (SELECT auth.jwt() -> 'app_metadata' -> 'modules') = 'null'::jsonb THEN true
    WHEN jsonb_typeof((SELECT auth.jwt() -> 'app_metadata' -> 'modules')) = 'array'
      THEN (SELECT auth.jwt() -> 'app_metadata' -> 'modules') ? _module
    ELSE false
  END;
$function$;

REVOKE EXECUTE ON FUNCTION public.has_module_access(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_module_access(text) TO authenticated, service_role;

DROP POLICY IF EXISTS "Content items restricted read" ON public.content_items;
CREATE POLICY "Content items restricted read" ON public.content_items
  FOR SELECT TO authenticated
  USING (
    (SELECT public.has_module_access('content'))
    AND (SELECT public.has_any_role((SELECT auth.uid()), ARRAY['admin','manager','analyst','viewer']::public.app_role[]))
    AND (
      (SELECT public.has_any_role((SELECT auth.uid()), ARRAY['admin','manager','analyst']::public.app_role[]))
      OR status = ANY (ARRAY['published'::text, 'scheduled'::text])
    )
  );

DROP POLICY IF EXISTS "Campaigns restricted read" ON public.campaigns;
CREATE POLICY "Campaigns restricted read" ON public.campaigns
  FOR SELECT TO authenticated
  USING (
    (SELECT public.has_module_access('campaigns'))
    AND (SELECT public.has_any_role((SELECT auth.uid()), ARRAY['admin','manager','analyst']::public.app_role[]))
  );

DROP POLICY IF EXISTS "Admins and managers can read api_connections" ON public.api_connections;
CREATE POLICY "Admins can read api_connections" ON public.api_connections
  FOR SELECT TO authenticated
  USING ((SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role)));

DROP POLICY IF EXISTS "Team tasks visibility policy" ON public.team_tasks;
CREATE POLICY "Team tasks visibility policy" ON public.team_tasks
  FOR SELECT TO authenticated
  USING (
    (SELECT public.has_module_access('team'))
    AND (
      (SELECT public.has_any_role((SELECT auth.uid()), ARRAY['admin','manager']::public.app_role[]))
      OR (
        (SELECT public.has_any_role((SELECT auth.uid()), ARRAY['admin','manager','analyst','viewer']::public.app_role[]))
        AND EXISTS (
          SELECT 1
          FROM public.team_members m
          WHERE m.id = team_tasks.member_id
            AND m.user_id = (SELECT auth.uid())
        )
      )
    )
  );

DROP POLICY IF EXISTS "Team KPI visibility policy" ON public.team_monthly_kpis;
CREATE POLICY "Team KPI visibility policy" ON public.team_monthly_kpis
  FOR SELECT TO authenticated
  USING (
    (SELECT public.has_module_access('team'))
    AND (
      (SELECT public.has_any_role((SELECT auth.uid()), ARRAY['admin','manager']::public.app_role[]))
      OR (
        (SELECT public.has_any_role((SELECT auth.uid()), ARRAY['admin','manager','analyst','viewer']::public.app_role[]))
        AND EXISTS (
          SELECT 1
          FROM public.team_members m
          WHERE m.id = team_monthly_kpis.member_id
            AND m.user_id = (SELECT auth.uid())
        )
      )
    )
  );

CREATE OR REPLACE FUNCTION public.guard_task_self_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO 'public'
AS $function$
BEGIN
  -- Service-role writes carry no end-user JWT; administrators and managers
  -- may update task approvals through their authenticated session.
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  IF public.has_any_role(auth.uid(), ARRAY['admin','manager']::public.app_role[]) THEN
    RETURN NEW;
  END IF;

  IF NEW.member_id IS DISTINCT FROM OLD.member_id
     OR NEW.title IS DISTINCT FROM OLD.title
     OR NEW.priority IS DISTINCT FROM OLD.priority
     OR NEW.due_date IS DISTINCT FROM OLD.due_date
     OR NEW.campaign_id IS DISTINCT FROM OLD.campaign_id
     OR NEW.hours_logged IS DISTINCT FROM OLD.hours_logged
     OR NEW.approval_status IS DISTINCT FROM OLD.approval_status THEN
    RAISE EXCEPTION 'Only a manager or administrator can decide task approvals'
      USING ERRCODE = '42501';
  END IF;

  -- Employees may request completion, but cannot mark a task approved.
  IF NEW.status = 'Done'
     AND OLD.status IS DISTINCT FROM 'Done'
     AND NEW.approval_status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'Task completion must remain pending manager approval'
      USING ERRCODE = '42501';
  END IF;

  NEW.updated_by := auth.uid();
  NEW.updated_at := now();
  RETURN NEW;
END;
$function$;

NOTIFY pgrst, 'reload schema';