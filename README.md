# Mealiably frontend

Mealiably is a browser frontend for the Rails meal-planning API.

## Run locally

With Node.js installed, run `node preview.cjs` from this folder and open [Mealiably](http://localhost:3000/). The preview expects Rails at `http://127.0.0.1:3031`.

If Rails uses another address, set `DAYPLATE_API_ORIGIN` before starting the preview. Set `DAYPLATE_PORT` to change the preview port. Configure Rails to accept the address you use to open Mealiably and to redirect confirmation links to that same entry page.

## Prepare the hosted frontend

Run these commands in PowerShell. Enter the public HTTPS URL of the Rails service when prompted.

```powershell
$env:DAYPLATE_API_ORIGIN = Read-Host "Public Rails origin"
node prepare-hosted.cjs
```

The script puts the website files in `dist` with the Rails address embedded in `index.html`. Once the build succeeds and Wrangler is signed into the intended Cloudflare account, use `npx wrangler deploy` from this folder. Set Rails' `DAYPLATE_FRONTEND_URL` to the resulting `workers.dev` address so Rails accepts requests from Mealiably and returns users there after email confirmation.

## Test without sending email or calling AI

Run `node --test tests/recipe-details.test.mjs` for the recipe display checks. For the desktop and phone journeys, install `playwright-core` locally, set `DAYPLATE_BROWSER_EXECUTABLE` to the path of an installed Chrome or Chromium, and run `node --test tests/friends-pilot.browser.cjs`. If Playwright is installed elsewhere, set `DAYPLATE_PLAYWRIGHT_MODULE` to its package path. These browser tests intercept requests and simulate the Rails responses.
