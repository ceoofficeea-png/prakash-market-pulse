-- 0024: show AED instead of $ in seeded AI insight text.
-- Replaces the dollar sign only on the four seeded insights that contain
-- amounts. Safe to re-run: once replaced, no '$' remains on those rows.

update public.ai_insights
   set summary = replace(summary, '$', 'AED '),
       recommendation = replace(recommendation, '$', 'AED '),
       impact_estimate = replace(impact_estimate, '$', 'AED ')
 where title in (
   'PM-KUSUM campaign CPL rising 23% week-over-week',
   'LinkedIn outperforms in GCC tenders campaign',
   '38 high-value leads idle for over 14 days',
   'Vietnam showing highest lead-to-quote rate'
 );

notify pgrst, 'reload schema';
