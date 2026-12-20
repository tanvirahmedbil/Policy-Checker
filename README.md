# Clinic Policy Checker

A desktop app (Windows, macOS, Linux) that checks an aesthetic clinic's social media posts and ads against Meta (Facebook / Instagram) and Google (Ads, Business Profile, YouTube) policies.

For each piece of content it shows:

- **Overall risk:** No issues / Low / Medium / High / Danger, plus a 0–100 risk score.
- **Each violation:** the words that triggered it, which platform, which official policy, why it is a problem, and how to fix it.
- **Notes:** extra tips (targeting, disclaimers, landing page checks) when AI review is on.

## Features

| Feature | How it works |
|---|---|
| Rule checks (offline, free) | 19 rules written for aesthetic clinics: prescription medicines (Botox, GLP-1 "skinny jabs"), personal attributes ("your wrinkles"), before/after, guaranteed results, safety claims, nudity, graphic content, minors, discounts, editorial, and more. Severity changes by **post vs ad** and by **region** (e.g. Botox ads are *Danger* in the UK/EU/AU). |
| Image checklist | Tick what the image shows (before/after, body close-up, needles, nudity, product vial, minor). |
| Ad audience checks | Flags under-18 targeting and health-based audiences. |
| Deep AI review (optional) | Sends the text and images to Claude, with the latest downloaded policy text, for context-aware review. Needs an Anthropic API key; the key is stored encrypted with the OS keychain. |
| Policy update monitor | Re-reads the official policy pages on a schedule (default daily), saves a copy, and shows exactly which lines changed. Desktop notification on changes. Runs from the tray when the window is closed. |
| Rule updates | Downloads newer `rules.json` / `policy-sources.json` from this repository automatically, so publishing a new rule version updates every install. |
| History + PDF | Every check is saved locally; export any result as a PDF report. |

## Run it

```bash
npm install
```

```bash
npm start
```

## Build installers

```bash
npm run dist:win
```

```bash
npm run dist:mac
```

Installers appear in `dist/`. Build the Windows installer on Windows and the macOS one on a Mac.

## Tests

```bash
npm test
```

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
src/renderer/              User interface (HTML/CSS/JS)
data/rules.json            Rule set
data/policy-sources.json   Official policy pages to watch
```

## Limits

- This is a screening tool, not legal advice. Always confirm with the official policy page linked in each finding.
- Rule checks read text only. Images are analysed only by the AI review, or by the checklist you tick.
- Some policy URLs (especially Meta sub-pages) may move. The app shows an error next to any page it cannot read; fix the URL in **Settings → Policy sources**.
