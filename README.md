# Browsing

Minimal monochrome browser built on Electron (Chromium). DuckDuckGo is the default search.

## Project layout

```
main.js              window, shortcuts, downloads, permissions, ad blocker, VPN, updates, saved data
preload.js           the safe bridge between the window and main.js
adlog.js             the ad blocker's record of what it blocked, and where from
account.js           Browsing account: sign in, profile, friends and sync (talks to Supabase from the main process)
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

## Sync (v1.9.4)

When you are signed in to your Browsing account, these follow you to your other devices (Settings > Sync):

- **Bookmarks**: merged between devices. Removing a bookmark removes it everywhere.
- **Settings and appearance**: theme, colours, layout, search engine and the customise options. The most recently changed copy wins.
- **Open tabs** (off by default): each device shares its open pages. Look at them in History > Devices. They never replace your own tabs.

Sync only runs while signed in, never sends passwords or browsing history, and is stored in the `sync_data` table that `supabase/setup.sql` already creates (only your own rows can be read or written). Turning "Open tabs" off removes this device's tabs from your account on the next sync.

First time you sign in on a new device, the settings already saved in your account are applied to it.

## Customise (v1.9.4)

Settings > Customise: tab width, tab shape, address bar width and shape, an accent colour, and which toolbar buttons are shown.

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
