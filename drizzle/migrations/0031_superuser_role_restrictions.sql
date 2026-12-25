-- 0031: superuser role restrictions.
--
-- * Only a superuser may assign or remove the `superuser` role.
-- * Nobody may delete or demote the last superuser.
-- * admin_set_user_role now enforces these rules, matching the application
--   server functions.

create or replace function public.admin_set_user_role(_user_id uuid, _role public.app_role)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  target_is_superuser boolean := false;
  caller_is_superuser boolean := false;
begin
  if auth.uid() is null or not public.has_role(auth.uid(), 'admin') then
    raise exception 'Only administrators can change roles' using errcode = '42501';
  end if;

  if _user_id is null then
    raise exception 'A user id is required' using errcode = '22004';
  end if;

  if not exists (select 1 from auth.users where id = _user_id) then
    raise exception 'Unknown user %', _user_id using errcode = '23503';
  end if;

  select exists (
    select 1 from public.user_roles where user_id = _user_id and role::text = 'superuser'
  ) into target_is_superuser;

  select public.current_is_superuser(auth.uid()) into caller_is_superuser;

  -- Only superusers may grant or revoke the superuser role, or touch a
  -- superuser account's role at all.
  if _role::text = 'superuser' or target_is_superuser then
    if not caller_is_superuser then
      raise exception 'Only superusers can change a superuser role' using errcode = '42501';
    end if;
  end if;

  -- Never leave the workspace without a superuser.
  if target_is_superuser and _role::text <> 'superuser' then
    if not exists (
      select 1 from public.user_roles where role::text = 'superuser' and user_id <> _user_id
    ) then
      raise exception 'The last superuser cannot be demoted' using errcode = '42501';
    end if;
  end if;

  -- Never leave the workspace without an administrator.
  if _role <> 'admin'
     and exists (select 1 from public.user_roles where user_id = _user_id and role = 'admin')
     and not exists (select 1 from public.user_roles where role = 'admin' and user_id <> _user_id) then
    raise exception 'The last administrator cannot be demoted' using errcode = '42501';
  end if;

  delete from public.user_roles where user_id = _user_id;
  insert into public.user_roles (user_id, role) values (_user_id, _role)
  on conflict (user_id, role) do nothing;
end;
$$;

revoke all on function public.admin_set_user_role(uuid, public.app_role) from public;
grant execute on function public.admin_set_user_role(uuid, public.app_role) to authenticated, service_role;

notify pgrst, 'reload schema';
