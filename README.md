

## Keys and settings (Vercel)

The link checker runs as a Vercel function on the same site (`api/check-link.ts`), so it needs no other service. Its keys are kept in Vercel's settings, not in the code.

1. Get a new key from IPQualityScore. The old key was in this public repo, so turn it off in your IPQualityScore account.
2. In Vercel, open the project > Settings > Environment Variables. Add `IPQS_API_KEY`. Add `VIRUSTOTAL_API_KEY` too if you have a VirusTotal key.
3. Deploy again so the new values are used.

Only the live site and local development can call the checker. To allow another site, add it to the `ALLOWED_ORIGINS` variable. Each visitor can run 20 checks a minute.

"I think this result is wrong" reports go to the site's Vercel logs. Open Project > Logs and search for `link-report`.

To try the functions on your computer, run `npx vercel dev` instead of `npm run dev`.
