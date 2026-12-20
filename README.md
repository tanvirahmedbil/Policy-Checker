# Clinic Policy Checker

A desktop app (Windows, macOS, Linux) that checks an aesthetic clinic's social media posts and ads against Meta (Facebook / Instagram) and Google (Ads, Business Profile, YouTube) policies.

For each piece of content it shows:

- **Overall risk:** No issues / Low / Medium / High / Danger, plus a 0–100 risk score.
- **Each violation:** the words that triggered it, which platform, which official policy, why it is a problem, and how to fix it.
- **Notes:** extra tips (targeting, disclaimers, landing page checks) when AI review is on.

## Features

| Feature | How it works |
|---|---|
| Rule checks (offline, free) | 20 rules written for aesthetic clinics: prescription medicines (Botox, GLP-1 "skinny jabs"), personal attributes ("your wrinkles"), skin whitening / fairness, before/after, guaranteed results, safety claims, nudity, graphic content, minors, discounts, editorial, and more. Works on **English and Bangla** text. Severity changes by **post vs ad** and by **region** (e.g. Botox ads are *Danger* in the UK/EU/AU and Bangladesh). |
| Load from link | On the Check page, paste a **YouTube video**, **Facebook / Instagram post**, **Google Drive file** (image or video) or **Google Doc** link. The caption, image and (for YouTube) the spoken words from the video captions are loaded for checking. |
| Image checklist | Tick what the image shows (before/after, body close-up, needles, nudity, product vial, minor). |
| Ad audience checks | Flags under-18 targeting and health-based audiences. |
| Deep AI review (optional) | Sends the text and images to Claude, with the latest downloaded policy text, for context-aware review. Needs an Anthropic API key; the key is stored encrypted with the OS keychain. |
| Policy update monitor | Re-reads the official policy pages on a schedule (default daily), saves a copy, and shows exactly which lines changed. Desktop notification on changes. Runs from the tray when the window is closed. |
| Rule updates | Downloads newer `rules.json` / `policy-sources.json` from this repository automatically, so publishing a new rule version updates every install. |
| Page scanning from a link | Paste a Facebook page, Instagram profile, YouTube channel, Meta Ad Library or website link. Every post caption (and, with AI, its image) is checked, and posts are listed worst first with their findings and a link to each post. |
| Scheduled page scans | "Watch this page" re-scans a page daily, weekly or monthly in the background (hidden window or API). Only posts that are **new** since the last scan trigger a desktop notification; they are marked NEW and counted on the sidebar badge. |
| History + PDF | Every check is saved locally; export any result as a PDF report. |

## Run it

```bash
npm install
```

```bash
npm start
```

## Build installers

**Easiest: GitHub Actions.** Every push builds the Windows installer (`.exe`) and the Mac disk image (`.dmg`) on real Windows and Mac machines. Open the repository's **Actions** tab → latest **Build installers** run → download from **Artifacts**. Pushing a tag such as `v0.1.0` also attaches the files to a GitHub Release.

**On your own computer:**

```bash
npm run dist:win
```

```bash
npm run dist:mac
```

Installers appear in `dist/`. Build the Windows installer on Windows and the Mac one on a Mac.

The installers are not code-signed yet. On first run Windows SmartScreen shows "Windows protected your PC": click **More info → Run anyway**. On Mac, right-click the app → **Open**. Buying a code-signing certificate removes these warnings.

## Tests

```bash
npm test
```

## Page scanning

| Link | Browser method (default) | Official API method (optional) |
|---|---|---|
| Facebook page | Scrolls the page, expands "See more", reads each post | Meta access token: reads the posts of Pages you manage |
| Instagram profile | Collects post links, opens each, reads the caption | Meta token: your own business account, or other business/creator accounts via Business Discovery |
| YouTube channel / video | Opens each video, reads title + description | YouTube Data API key |
| Meta Ad Library | Reads each ad card (checked as **ads**) | n/a |
| Any website / landing page | Reads the page text (checked as **ad** landing page) | n/a |

- The browser method opens a visible window with its own saved login. If Facebook or Instagram asks you to log in, log in there; the scan waits up to 5 minutes.
- It reads pages at a gentle pace (1.5–3 s between pages), up to 100 posts per scan. Press **Stop** at any time; posts read so far are still checked.
- Social sites change their page layout often, which can break the browser method. The API method does not have this problem and stays within the platforms' terms, so use it for pages you manage. Meta's terms restrict automated collection, so use the browser method only on pages you own or manage.
- **Meta token:** create an app at developers.facebook.com, add the Facebook Login and Instagram Graph API products, then generate a user token with `pages_show_list`, `pages_read_engagement` and `instagram_basic` (plus `instagram_manage_insights` / business discovery access for other accounts). Paste it in **Settings → Page scanning**.
- **YouTube key:** create an API key in Google Cloud Console with the YouTube Data API v3 enabled.

### Watched pages

1. Scan a page, then press **Watch this page** and pick how often (daily → monthly). That scan becomes the starting point.
2. The app checks every 15 minutes for watched pages that are due and scans them one at a time in a hidden window (or via the API).
3. New posts with issues trigger a notification, a NEW tag and a badge on **Scan a page**. For websites, a changed page counts as new.
4. If a scheduled browser scan hits a login page, it does not pop up a window. You get a notification asking you to press **Scan now** once and log in. Failed scans retry after 2 hours.
5. Scheduled scans need the app running (it stays in the tray when the window is closed; turn on **Start when I log in** in Settings).

## Updating the rules for every user

1. Edit `data/rules.json` (or `data/policy-sources.json`).
2. Raise its `version` (format `YYYY.MM.DD`).
3. Push to `main`. Installed apps pick it up on their next scheduled check, or via **Policy updates → Update rules**.

## Project layout

```
src/main/main.js           Electron main process: windows, tray, scheduling, IPC
src/main/analyzer.js       Rule engine (pure functions, unit tested)
src/main/aiAnalyzer.js     Optional Claude review with structured JSON output
src/main/policyMonitor.js  Policy page monitor (hidden browser window, change diff)
src/main/scanner/          Page scanning: link detection, browser readers, Meta/YouTube APIs
src/renderer/              User interface (HTML/CSS/JS)
data/rules.json            Rule set
data/policy-sources.json   Official policy pages to watch
```

## Load from link

| Link | What is loaded |
|---|---|
| YouTube video or Short | Title, description, spoken words (from the video's captions, if it has any) and thumbnail. Platform is set to Google. |
| Facebook / Instagram post | Caption and image. Platform is set to Meta. |
| Google Drive file | The image, or the preview picture of a video. Paste the caption yourself. |
| Google Doc | The document text becomes the caption. |

Private files and posts: share them as "Anyone with the link can view", or press **Log in to Google / Facebook / Instagram** under the link box once. Drive folders are not supported; copy the link of one file. Images are checked by the Deep AI review; large images are shrunk automatically.

## Limits

- This is a screening tool, not legal advice. Always confirm with the official policy page linked in each finding.
- Bangla rules use common spellings; the AI review catches other wordings.
- A Drive video is checked by its preview picture only, not every frame.
- Rule checks read text only. Images are analysed only by the AI review, or by the checklist you tick.
- Some policy URLs (especially Meta sub-pages) may move. The app shows an error next to any page it cannot read; fix the URL in **Settings → Policy sources**.
