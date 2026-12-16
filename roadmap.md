# Prakash Pump Marketing Command Center — Roadmap

## Stage 1 (now)
- [x] Design system (graphite + signal orange)
- [x] Sign-in (email, Google, Lovable), profiles, roles (admin/manager/analyst/viewer)
- [x] Shared database schema + demo data for all modules
- [x] App shell: sidebar with 13 modules, global filters (date, country, platform, campaign)
- [x] 1 Executive Overview
- [x] 2 Social Media Management (+ post detail)
- [x] 3 Google Ads & Meta Ads
- [x] 4 Website & SEO Analytics
- [x] 5 Content Management (+ item detail)
- [x] 6 Campaign Management (+ campaign detail)
- [x] 7 CRM & Leads (+ lead detail)
- [x] 8 Geography & Market Intelligence (+ country detail)
- [x] 9 Competitor Intelligence (+ competitor detail)
- [x] 10 Team Performance (+ member detail)
- [x] 11 AI Marketing Intelligence
- [x] 12 Reports & CEO Dashboard
- [x] 13 Administration & API Connections (users & roles)

## Stage 2 (later)
- Live API integrations (Google Ads, Meta, LinkedIn, GA4, Search Console, CRM)
- Live AI analysis

## Dashboard expansion
- [x] Global daily/weekly/monthly/quarterly/yearly comparisons and KPI/trend indicators (unavailable history explicitly shown as —)
- [x] Social multi-account selector, Snapchat/X channel metrics
- [x] Demo WhatsApp analytics card and tab
- [x] Verify period rules and signed-in dashboard interactions
- [x] Prakash AI Avatar analytics tab on /ai (KPIs, model breakdown, sentiment tags, conversion funnel)
- [x] CRM: "Prakash AI Avatar" lead source filter/badge + avatar consultation panel on lead detail
- [x] Overview: AI Avatar summary strip linking to avatar analytics

## Selected security remediation
- [x] Apply module-access changes immediately using protected database grants
- [x] Enforce current module grants on CRM lead and Social post reads
- [x] Restrict Meta Page and Instagram imports to accounts discovered for the saved token
- [x] Restrict report reads to users granted access to the reports module
- [x] Remove internal setup paths and database details from task and sync errors
- [x] Remove administrator assignment from public first-signup flow
- [ ] Restrict website connector destinations to approved domains — waiting for the owner to confirm which domains must remain supported
