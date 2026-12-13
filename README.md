# Browsing

Minimal monochrome browser built on Electron (Chromium). DuckDuckGo is the default search.

## Project layout

```
main.js              window, shortcuts, downloads, permissions, ad blocker, VPN, updates, saved data
preload.js           the safe bridge between the window and main.js
adlog.js             the ad blocker's record of what it blocked, and where from
account.js           Browsing account: sign in, profile, friends (talks to Supabase from the main process)
supabase.json        your Supabase project URL and public key (empty until you fill it in)
guest-preload.js     runs inside every web page (Chrome compatibility, ad hiding, home screen bridge)
servers.json         VPN server list (the VPN is currently marked work in progress)
src/
  index.html         the browser window
  internal.html      the new tab page, error page and sticker editor
  js/app.js          all of the window's behaviour (see the table of contents at the top)
  js/account.js      the account screens: sign in, profile editor, friends
  css/
    theme.css        colours, font, scrollbars
    style.css        tab bar, toolbar, address bar, menu
    dock.css         tab bar position (top, bottom, left, right), segmented controls
    settings.css     the settings sheet and its controls
    polish.css       panels, animations, pen, ad blocker, VPN notice
    account.css      the account screens
supabase/setup.sql   run once in Supabase to create the tables, rules and picture storage
SUPABASE-SETUP.md    step-by-step guide to setting up accounts
build/               installer icons (icon.png, icon.ico)
logo/                logo files
.github/workflows/   release.yml (builds and publishes a release) and build.yml (manual or tag build)
```

## Browsing account (optional)
Click the person icon in the toolbar. An account gives you a profile (picture, GIF banner, bio, favourite websites,
stickers, accent colour) and friends. Browsing works the same without one. Setup is in `SUPABASE-SETUP.md`.

## Ad blocker
The toolbar button next to reload switches the blocker on or off and opens "What was blocked": each source, the pages it
appeared on and the kind of request (script, image, tracker and so on). Pages opened in the background (Ctrl+click,
"Open link in new tab", or several at once) load one at a time to save memory, and the Settings option
"Tabs kept in memory" puts your oldest idle tabs to sleep.

## Shortcuts
Ctrl+T, Ctrl+W, Ctrl+R, Ctrl+L, Ctrl+Tab, Alt+Left, Alt+Right.

## Building a Windows installer
Double-click `build-windows.bat`, or push to `main` and let the "Build and Release" workflow do it.
The version in `package.json` decides the release number.
