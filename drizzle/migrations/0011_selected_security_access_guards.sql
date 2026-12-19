-- Reconcile missing database-backed module grants from trusted auth metadata.
-- An unset module list has historically meant unrestricted dashboard access.
INSERT INTO public.user_module_access (user_id, modules, can_upload_excel)
SELECT
  u.id,
  CASE
    WHEN jsonb_typeof(u.raw_app_meta_data -> 'modules') = 'array'
      THEN ARRAY(SELECT jsonb_array_elements_text(u.raw_app_meta_data -> 'modules'))
    ELSE ARRAY['overview','reports','ai','social','ads','web','content','campaigns','crm','markets','competitors','team','admin']::text[]
  END,
  false
FROM auth.users AS u
ON CONFLICT (user_id) DO NOTHING;

-- Keep reports scoped to accounts whose authoritative module grant includes it.
DROP POLICY IF EXISTS "Team members with a role can read" ON public.reports;
CREATE POLICY "Team members with a role can read" ON public.reports
  FOR SELECT TO authenticated
  USING (
    (SELECT public.has_module_access('reports'))
    AND (SELECT public.has_any_role((SELECT auth.uid()), ARRAY['admin','manager','analyst','viewer']::public.app_role[]))
  );

-- AI insight reads must respect the same authoritative module grant as the UI.
DROP POLICY IF EXISTS "Team members with a role can read" ON public.ai_insights;
CREATE POLICY "Team members with a role can read" ON public.ai_insights
  FOR SELECT TO authenticated
  USING (
    (SELECT public.has_module_access('ai'))
    AND (SELECT public.has_any_role((SELECT auth.uid()), ARRAY['admin','manager','analyst','viewer']::public.app_role[]))
  );

-- Analysts may still update other lead fields, but cannot inflate lead scores.
CREATE OR REPLACE FUNCTION public.guard_lead_score_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO 'public'
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.score IS DISTINCT FROM OLD.score
     AND NOT public.has_any_role((SELECT auth.uid()), ARRAY['admin','manager']::public.app_role[]) THEN
    RAISE EXCEPTION 'Only administrators and managers can change lead scores'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS guard_lead_score_change ON public.leads;
CREATE TRIGGER guard_lead_score_change
  BEFORE UPDATE OF score ON public.leads
  FOR EACH ROW EXECUTE FUNCTION public.guard_lead_score_change();

-- Restrict active-session inspection to the session owner or an administrator.
CREATE OR REPLACE FUNCTION public.check_user_active_session(_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_active_record RECORD;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  IF _user_id IS NULL OR (_user_id IS DISTINCT FROM v_actor AND NOT public.has_role(v_actor, 'admin'::public.app_role)) THEN
    RAISE EXCEPTION 'Not allowed to check this session' USING ERRCODE = '42501';
  END IF;

  UPDATE public.user_active_sessions
  SET is_active = false
  WHERE user_id = _user_id
    AND is_active = true
    AND last_active_at < (now() - interval '5 minutes');

  SELECT last_active_at, logged_in_at, user_agent
  INTO v_active_record
  FROM public.user_active_sessions
  WHERE user_id = _user_id
    AND is_active = true
    AND last_active_at >= (now() - interval '5 minutes')
  ORDER BY last_active_at DESC
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'is_locked', true,
      'last_active_at', v_active_record.last_active_at,
      'logged_in_at', v_active_record.logged_in_at
    );
  END IF;
  RETURN jsonb_build_object('is_locked', false);
END;
$function$;

-- Sign-out can end only a session belonging to the caller.
CREATE OR REPLACE FUNCTION public.deactivate_user_session(_session_token text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
BEGIN
  IF v_actor IS NULL OR _session_token IS NULL THEN
    RETURN false;
  END IF;

  UPDATE public.user_active_sessions
  SET is_active = false
  WHERE session_token = _session_token
    AND user_id = v_actor
    AND is_active = true;

  RETURN FOUND;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.check_user_active_session(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_user_active_session(uuid) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.deactivate_user_session(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.deactivate_user_session(text) TO authenticated, service_role;

-- Do not allow direct updates that could deactivate or rewrite another session.
DROP POLICY IF EXISTS "Users can update own session" ON public.user_active_sessions;
REVOKE UPDATE ON TABLE public.user_active_sessions FROM authenticated;

-- Serialize active-session inserts per user and reject a second fresh session.
CREATE OR REPLACE FUNCTION public.guard_user_active_session_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
BEGIN
  -- Trusted server-side maintenance has no end-user JWT.
  IF v_actor IS NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.user_id IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'A session can only be created for the signed-in account'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(NEW.user_id::text));

  UPDATE public.user_active_sessions
  SET is_active = false
  WHERE user_id = NEW.user_id
    AND is_active = true
    AND last_active_at < (now() - interval '5 minutes');

  IF EXISTS (
    SELECT 1
    FROM public.user_active_sessions
    WHERE user_id = NEW.user_id
      AND is_active = true
      AND last_active_at >= (now() - interval '5 minutes')
  ) THEN
    RAISE EXCEPTION 'This account already has an active session'
      USING ERRCODE = '23505';
  END IF;

  NEW.is_active := true;
  NEW.last_active_at := now();
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS guard_user_active_session_insert ON public.user_active_sessions;
CREATE TRIGGER guard_user_active_session_insert
  BEFORE INSERT ON public.user_active_sessions
  FOR EACH ROW EXECUTE FUNCTION public.guard_user_active_session_insert();

NOTIFY pgrst, 'reload schema';