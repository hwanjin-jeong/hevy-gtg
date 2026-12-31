# Hevy GTG

[Live Demo](https://hevy-gtg.hevy-gtg.workers.dev/)

Hevy GTG is a one-tap Grease the Groove tracker. It logs short sets throughout the day and combines them into one daily Hevy workout.

## Judges: how to test

1. Open the [live demo](https://hevy-gtg.hevy-gtg.workers.dev/) and choose **Connect Hevy**. Sign in with your own Hevy account and authorize access to read exercise templates and manage workouts.
2. In **Setup**, pick one to three exercises such as **Pull Up**, set the reps per tap, and save. Choose **Start logging**.
3. On **Log**, tap an exercise button two or three times. Wait for **Synced**, or tap the sync badge to retry.
4. Open Hevy and find one workout titled `Daily GTG — YYYY-MM-DD` for today. Confirm it contains the sets you logged. Tap again in Hevy GTG and confirm that the same workout gains one set.
5. Open **History** to see daily totals, average gap, and the spread score. The spread score appears after three sets.

Daily workouts are private by default. In **Setup**, turn off **Keep Daily GTG private**, save, and choose **Sync now** to make today's synced workout public. To revoke access, open your Hevy profile settings and remove Hevy GTG under **Apps and AI plugins**. See the [Hevy Developer Terms](https://developers.hevy.com/terms).

## Data we store

- Cloudflare D1 stores your Hevy user ID, username, profile picture URL, encrypted OAuth access and refresh tokens, token expiration, and hashed app sessions. It also stores your exercise selections and settings, logged sets and timestamps, and daily Hevy workout IDs and sync status.
- Your browser holds an HTTP-only session cookie and briefly uses a separate HTTP-only cookie to validate the OAuth callback. Local storage keeps your latest account summary and queued set changes so you can log offline.
- **Log out** ends the app session. You can revoke the Hevy integration from your Hevy profile settings.

## Local setup

1. Install Node.js 22.19 or later and run `npm ci`.
2. Create an OAuth app in the [Hevy Developer Portal](https://developers.hevy.com/apps). Select `modify-workout` and `read-exercise`. Register the exact callback URL. For local development use `http://localhost:8787/oauth/callback` if the portal accepts it. If the portal requires HTTPS, use an HTTPS development URL and set `APP_BASE_URL` to that origin.
3. In `wrangler.jsonc`, set `HEVY_CLIENT_ID` and `APP_BASE_URL` to your app ID and origin. Copy `.dev.vars.example` to `.dev.vars`, set the Hevy client secret, and set `TOKEN_ENC_KEY` to the output of `openssl rand -base64 32`. Keep that key stable for any database with existing users.
4. Run `npm run db:migrate:local` and `npm run dev`. Open the configured origin.

| Setting | Location | Purpose |
| --- | --- | --- |
| `DB` | Wrangler binding | D1 database `gtg-db` |
| `APP_BASE_URL` | Wrangler variable | Exact app origin, with no trailing slash |
| `HEVY_CLIENT_ID` | Wrangler variable | Public Hevy OAuth app ID |
| `HEVY_CLIENT_SECRET` | Secret | Server-side Hevy token exchange |
| `TOKEN_ENC_KEY` | Secret | Base64-encoded 32-byte AES-GCM key |

Wrangler sends the two HTML entry paths and the API and OAuth namespaces through the Worker first. That lets it attach security headers to the HTML and keep API and OAuth errors out of the frontend. Static JS assets are served directly. Missing assets get an HTTP 404. Invocation logs are disabled to avoid recording OAuth callback URLs, which can carry a single-use authorization code.

## Deployment

Create a Cloudflare D1 database named `gtg-db` and replace the placeholder database ID in `wrangler.jsonc`. Set the production HTTPS origin and register its exact `/oauth/callback` URL with Hevy. Configure secrets with `npx wrangler secret put HEVY_CLIENT_SECRET` and `npx wrangler secret put TOKEN_ENC_KEY`. Then run `npm run db:migrate:remote` and `npm run deploy`.

## Verification

Run `npm run typecheck`, `npm test`, and `npm run build`. The tests use mocked Hevy responses.

To verify with a real Hevy development app, open the configured origin, click **Connect Hevy**, and approve access. Confirm that the page displays your Hevy username after the redirect and after a reload. Click **Log out** and confirm that the page offers to connect again. Repeat sign-in and decline access to check the denial flow. This real-account check requires a registered Hevy OAuth app and its credentials.

## Logging and syncing

After connecting Hevy, choose one to three exercises in **Setup** and set the reps per tap. Use **Log** to record sets, check the cooldown, or undo the latest set. **History** shows the last 14 days, today's spacing, and a seven-day summary. Average gaps use consecutive sets within each local day.

Once the app has loaded online, it can reopen from its cached shell. The browser stores the latest account summary and queues pending changes per account. Queued changes are retried when the connection returns, when the app comes back into view, or on the next tap. **Sync now** retries unsynced days within the last 14 days. The app sends the full day to Hevy, using the saved workout ID for updates. Hevy workouts are private by default. If you undo the last set of a day after it already synced, the original entry stays in Hevy because the API has no workout-delete endpoint.

## Real-account checks before submission

- [ ] On the deployed HTTPS URL, connect with a clean browser session and a real Hevy account. Verify approval, reload, logout, and the declined-access flow. Confirm a separate judge/test account can connect.
- [ ] Log three Pull Up sets over three minutes. In Hevy, verify one private workout for today with all three sets. Check how a bodyweight set sent with `weight_kg: null` displays and confirm a single-set workout is accepted when its start and end timestamps match.
- [ ] Force-close and reopen the PWA, then log another set. Verify the same workout now has four sets and that Hevy includes the update in workout statistics.
- [ ] Log offline and reload. Restore connectivity and verify that the queued set appears once in the same workout.
- [ ] Turn off **Keep Daily GTG private**, save, and sync. Confirm that the existing workout becomes public. Revoke the integration in Hevy, attempt another sync, and verify the app offers reconnection when Hevy rejects the token.
- [ ] After the Hevy access token expires, confirm a sync rotates the refresh token and succeeds without a new login.

Local verification uses mocked Hevy responses. The live checks need a registered OAuth app, deployment URL, and test account. For the public source submission, see the [MIT License](LICENSE).
