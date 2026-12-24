-- 0027: let signed-in superusers manage users and call superuser helpers.
--
-- * `current_is_superuser(uuid)` is read by the server with the service-role
--   client, so service_role must be allowed to execute it (0025/0026 only
--   granted it to authenticated). The same applies to the other superuser and
--   reset helpers.
-- * Re-applies the superuser-aware role helpers without relying on a new enum
--   value in the same transaction (safe when run on a live database).
-- * Syncs existing superusers into `user_roles` and recreates
--   `set_superuser_status` so the superuser group and auth metadata stay in step.

alter type public.app_role add value if not exists 'superuser';

create or replace function public.has_role(_user_id uuid, _role public.app_role)
returns boolean language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.user_roles
    where user_id = _user_id
      and (
        role = _role
        or (role::text = 'superuser' and _role::text = 'admin')
      )
  )
$$;

create or replace function public.has_any_role(_user_id uuid, _roles public.app_role[])
returns boolean language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.user_roles
    where user_id = _user_id
      and (
        role = any(_roles)
        or (role::text = 'superuser' and 'admin' = any(_roles::text[]))
      )
  )
$$;

create or replace function public.set_superuser_status(
  _target_user_id uuid,
  _status boolean
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  has_profile_flag boolean := false;
begin
  if auth.uid() is null or not public.current_is_superuser(auth.uid()) then
    raise exception 'Only superusers can change superuser status'
      using errcode = '42501';
  end if;

  if _target_user_id = auth.uid() and coalesce(_status, false) = false then
    raise exception 'You cannot remove your own superuser status'
      using errcode = '42501';
  end if;

  if coalesce(_status, false) then
    execute 'insert into public.user_roles (user_id, role) values ($1, $2::public.app_role) on conflict (user_id, role) do nothing'
      using _target_user_id, 'superuser';
  else
    delete from public.user_roles
     where user_id = _target_user_id and role::text = 'superuser';
  end if;

  update auth.users
     set raw_app_meta_data = jsonb_set(
           coalesce(raw_app_meta_data, '{}'::jsonb),
           '{is_superuser}',
           to_jsonb(coalesce(_status, false)),
           true
         ),
         updated_at = now()
   where id = _target_user_id;

  if not found then
    raise exception 'User not found';
  end if;

  -- Sync live profile flag storages when they exist.
  begin
    select exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'profiles'
         and column_name = 'is_superuser'
    ) into has_profile_flag;
    if has_profile_flag then
      execute 'update public.profiles set is_superuser = $1 where id = $2'
        using coalesce(_status, false), _target_user_id;
    end if;
  exception when others then
    null;
  end;

  if to_regclass('public.superusers') is not null then
    begin
      if coalesce(_status, false) then
        execute 'insert into public.superusers (user_id) values ($1) on conflict do nothing'
          using _target_user_id;
      else
        execute 'delete from public.superusers where user_id = $1' using _target_user_id;
      end if;
    exception when others then
      null;
    end;
  end if;

  return coalesce(_status, false);
end;
$$;

-- Put existing superusers into the superuser group. If the enum value was only
-- added by this script, the insert is retried on the next statement run.
do $sync$
begin
  begin
    execute $sql$
      insert into public.user_roles (user_id, role)
      select u.id, 'superuser'::public.app_role
        from auth.users u
       where public.current_is_superuser(u.id)
      on conflict (user_id, role) do nothing
    $sql$;
  exception when others then
    null;
  end;
end;
$sync$;

do $grants$
begin
  if to_regprocedure('public.current_is_superuser(uuid)') is not null then
    execute 'revoke all on function public.current_is_superuser(uuid) from public';
    execute 'grant execute on function public.current_is_superuser(uuid) to authenticated, service_role';
  end if;
  if to_regprocedure('public.current_user_is_superuser()') is not null then
    execute 'revoke all on function public.current_user_is_superuser() from public';
    execute 'grant execute on function public.current_user_is_superuser() to authenticated, service_role';
  end if;
  if to_regprocedure('public.superuser_user_ids()') is not null then
    execute 'revoke all on function public.superuser_user_ids() from public';
    execute 'grant execute on function public.superuser_user_ids() to authenticated, service_role';
  end if;
  execute 'revoke all on function public.set_superuser_status(uuid, boolean) from public';
  execute 'grant execute on function public.set_superuser_status(uuid, boolean) to authenticated, service_role';
  if to_regprocedure('public.reset_all_data_to_zero()') is not null then
    execute 'revoke all on function public.reset_all_data_to_zero() from public';
    execute 'grant execute on function public.reset_all_data_to_zero() to authenticated, service_role';
  end if;
end;
$grants$;

notify pgrst, 'reload schema';
