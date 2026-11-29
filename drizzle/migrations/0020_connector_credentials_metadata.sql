-- Connector credentials ------------------------------------------------------
-- Every in-dashboard connector keeps its full field set in metadata (JSONB);
-- access_token holds the primary secret so a row always shows whether the
-- provider is configured.
alter table if exists public.api_credentials
  add column if not exists metadata jsonb;

alter table if exists public.api_credentials
  add column if not exists test_message text,
  add column if not exists last_tested_at timestamptz,
  add column if not exists last_sync_at timestamptz;

-- Connector cards the Administration grid wires up.
insert into public.api_connections
  (provider, category, status, description, accounts_linked, sync_frequency, modules)
select v.provider, v.category, v.status, v.description,
       v.accounts_linked, v.sync_frequency, v.modules
from (values
  ('Snapchat', 'Social', 'Not connected',
   'Snap Ads spend, impressions and swipe-ups, plus Public Profile reach where available.',
   0, 'Daily', array['Social Media', 'Google & Meta Ads']::text[]),
  ('TikTok', 'Social', 'Not connected',
   'Profile followers, profile views and video engagement, fetched server-side so Indian ISPs never block the dashboard.',
   0, 'Daily', array['Social Media']::text[]),
  ('WhatsApp Business', 'CRM', 'Not connected',
   'Conversation volume and pump inquiry conversations from the WhatsApp Cloud API.',
   0, 'Daily', array['CRM & Leads', 'Social Media']::text[]),
  ('Prakash Pump Website', 'Web Analytics', 'Not connected',
   'Direct telemetry from prakashpump.com: traffic, top pages and high-intent catalog inquiries.',
   0, 'Hourly', array['Website & SEO', 'CRM & Leads']::text[])
) as v(provider, category, status, description, accounts_linked, sync_frequency, modules)
where not exists (
  select 1 from public.api_connections c
  where lower(c.provider) = lower(v.provider)
);
