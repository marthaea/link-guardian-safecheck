

## Keys and settings (Supabase)

The link checker's keys are kept in Supabase's secret settings, not in the code.

1. Get a new key from IPQualityScore. The old key was in this public repo, so turn it off in your IPQualityScore account.
2. In the Supabase dashboard, open Edge Functions > Secrets and add `IPQS_API_KEY`. Add `VIRUSTOTAL_API_KEY` too if you have a VirusTotal key.
3. Deploy the function again: `supabase functions deploy check-link`.
4. Run the new table for wrong-result reports: `supabase db push` (or paste `supabase/migrations/20261213090000_link_reports.sql` into the SQL editor).

Only the live site and local development can call the checker. To allow another site, add it to the `ALLOWED_ORIGINS` secret. Each visitor can run 20 checks a minute.
