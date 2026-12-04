CREATE TABLE public.user_module_access (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  modules text[] NOT NULL,
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);
GRANT ALL ON public.user_module_access TO service_role;
ALTER TABLE public.user_module_access ENABLE ROW LEVEL SECURITY;

INSERT INTO public.user_module_access (user_id, modules)
SELECT u.id,
       ARRAY(SELECT jsonb_array_elements_text(u.raw_app_meta_data -> 'modules'))
FROM auth.users AS u
JOIN public.profiles AS p ON p.id = u.id
WHERE jsonb_typeof(u.raw_app_meta_data -> 'modules') = 'array'
ON CONFLICT (user_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.has_module_access(_module text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT CASE
    WHEN (SELECT auth.uid()) IS NULL OR _module IS NULL THEN false
    WHEN (SELECT public.has_role((SELECT auth.uid()), 'admin'::public.app_role)) THEN true
    ELSE COALESCE(
      (
        SELECT uma.modules @> ARRAY[_module]::text[]
        FROM public.user_module_access AS uma
        WHERE uma.user_id = (SELECT auth.uid())
      ),
      true
    )
  END;
$function$;

REVOKE EXECUTE ON FUNCTION public.has_module_access(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_module_access(text) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';