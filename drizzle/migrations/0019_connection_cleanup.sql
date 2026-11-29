-- 0019: let administrators clear module data when an API connection is removed.
--
-- Administration -> API connections -> Remove deletes the rows of the modules
-- that no other connection still feeds (Website & SEO, Google & Meta Ads,
-- Social Media, CRM & Leads, Competitors, AI Intelligence, Content, Reports).
--
-- Most module tables already carry a "Managers delete" policy. These eight only
-- ever received SELECT / INSERT / UPDATE policies, so a delete sent from the
-- signed-in admin client matched no policy and silently removed nothing:
--
--   channel_daily_metrics, social_accounts, social_account_daily,
--   web_daily_metrics, web_pages, seo_keywords,
--   competitors, competitor_monthly
--
-- This adds the same admin/manager delete policy the other module tables use.
-- Foreign-key cascades (competitor_monthly / competitor_activities under
-- competitors) run as the table owner, so ordering in the app is still
-- children-first but the cascade itself is not blocked by RLS.

do $$
declare t text;
begin
  foreach t in array array[
    'channel_daily_metrics',
    'social_accounts',
    'social_account_daily',
    'web_daily_metrics',
    'web_pages',
    'seo_keywords',
    'competitors',
    'competitor_monthly'
  ] loop
    execute format('drop policy if exists "Managers delete" on public.%I', t);
    execute format(
      'create policy "Managers delete" on public.%I for delete to authenticated using (public.has_any_role(auth.uid(), array[''admin'',''manager'']::public.app_role[]))',
      t
    );
  end loop;
end $$;

notify pgrst, 'reload schema';
