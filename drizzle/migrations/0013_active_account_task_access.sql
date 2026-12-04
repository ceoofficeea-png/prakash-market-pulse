CREATE OR REPLACE FUNCTION public.guard_task_self_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO 'public'
AS $function$
BEGIN
  -- Service-role writes carry no end-user JWT.
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = (SELECT auth.uid())
      AND lower(coalesce(p.account_status, '')) = 'active'
  ) THEN
    RAISE EXCEPTION 'This account is inactive or unavailable'
      USING ERRCODE = '42501';
  END IF;

  IF public.has_any_role((SELECT auth.uid()), ARRAY['admin','manager']::public.app_role[]) THEN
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

  IF NEW.status = 'Done'
     AND OLD.status IS DISTINCT FROM 'Done'
     AND NEW.approval_status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'Task completion must remain pending manager approval'
      USING ERRCODE = '42501';
  END IF;

  NEW.updated_by := (SELECT auth.uid());
  NEW.updated_at := now();
  RETURN NEW;
END;
$function$;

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
        AND EXISTS (
          SELECT 1
          FROM public.profiles p
          WHERE p.id = (SELECT auth.uid())
            AND lower(coalesce(p.account_status, '')) = 'active'
        )
      )
    )
  );

DROP POLICY IF EXISTS "Members update their own tasks" ON public.team_tasks;
CREATE POLICY "Members update their own tasks" ON public.team_tasks
  FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.team_members m
      WHERE m.id = team_tasks.member_id AND m.user_id = (SELECT auth.uid())
    )
    AND EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = (SELECT auth.uid())
        AND lower(coalesce(p.account_status, '')) = 'active'
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.team_members m
      WHERE m.id = team_tasks.member_id AND m.user_id = (SELECT auth.uid())
    )
    AND EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = (SELECT auth.uid())
        AND lower(coalesce(p.account_status, '')) = 'active'
    )
  );

DROP POLICY IF EXISTS "Direct managers decide task approvals" ON public.team_tasks;
CREATE POLICY "Direct managers decide task approvals" ON public.team_tasks
  FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.team_members m
      JOIN public.team_members me ON me.id = m.manager_id
      WHERE m.id = team_tasks.member_id
        AND me.user_id = (SELECT auth.uid())
    )
    AND EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = (SELECT auth.uid())
        AND lower(coalesce(p.account_status, '')) = 'active'
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.team_members m
      JOIN public.team_members me ON me.id = m.manager_id
      WHERE m.id = team_tasks.member_id
        AND me.user_id = (SELECT auth.uid())
    )
    AND EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = (SELECT auth.uid())
        AND lower(coalesce(p.account_status, '')) = 'active'
    )
  );

DROP POLICY IF EXISTS "Staff and owners read task updates" ON public.team_task_updates;
CREATE POLICY "Staff and owners read task updates" ON public.team_task_updates
  FOR SELECT TO authenticated
  USING (
    (SELECT public.has_any_role((SELECT auth.uid()), ARRAY['admin','manager']::public.app_role[]))
    OR EXISTS (
      SELECT 1
      FROM public.team_tasks t
      JOIN public.team_members m ON m.id = t.member_id
      WHERE t.id = team_task_updates.task_id
        AND m.user_id = (SELECT auth.uid())
        AND EXISTS (
          SELECT 1 FROM public.profiles p
          WHERE p.id = (SELECT auth.uid())
            AND lower(coalesce(p.account_status, '')) = 'active'
        )
    )
  );

DROP POLICY IF EXISTS "Authors append their own task updates" ON public.team_task_updates;
CREATE POLICY "Authors append their own task updates" ON public.team_task_updates
  FOR INSERT TO authenticated
  WITH CHECK (
    author_id = (SELECT auth.uid())
    AND EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = (SELECT auth.uid())
        AND lower(coalesce(p.account_status, '')) = 'active'
    )
    AND EXISTS (
      SELECT 1
      FROM public.team_tasks t
      JOIN public.team_members m ON m.id = t.member_id
      WHERE t.id = team_task_updates.task_id
        AND (
          m.user_id = (SELECT auth.uid())
          OR (SELECT public.has_any_role((SELECT auth.uid()), ARRAY['admin','manager']::public.app_role[]))
        )
    )
  );

NOTIFY pgrst, 'reload schema';