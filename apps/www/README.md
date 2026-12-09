# Lor marketing site

The site follows the `selfSignups` launch flag (`packages/utils/src/features.ts`,
read in `app/lib/signup.ts`). While it is off, every call to action is the
waitlist: the email forms submit through `/api/waitlist` to the existing API
and waitlist table (set `NEXT_PUBLIC_API_URL` to the API base URL in the www
deployment), and `/download` redirects to the waitlist. Once it is on and www
is rebuilt, the forms become "Get started" links to the app's signup and
`/download` serves the Mac app.

The prices the site states live in `app/lib/pricing.ts`. Keep them in step with
"Workspace pricing plan" in `reference/beta-pricing-runbook.md`.

## Adding the walkthrough

In `app/lib/launch.ts`, set `DEMO_VIDEO.src` to a public, direct MP4 or WebM
URL (not a YouTube/Loom watch page). Optionally set `poster` to a cover image
URL and `captions` to an English WebVTT file. For cross-origin captions, the
video and caption host must allow cross-origin requests from the site.
Local assets in `public/` can also use root-relative paths.

Rebuild and deploy www after updating the config. The recording replaces the
illustrated workspace preview below the signup form.
Without a video URL, the labeled illustration stays visible; there is no
empty player. Playback uses native controls without autoplay.

## GitHub stars

The header links to `GITHUB_URL` in `app/lib/urls.ts` and reads the public
repository's star count on the server. Next.js caches the count and
revalidates it hourly on traffic; no GitHub token is required. If GitHub is
unavailable, the button remains visible without a count. Opening the button
takes visitors to GitHub, where they can star the repository themselves.
