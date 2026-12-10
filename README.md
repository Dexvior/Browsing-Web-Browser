# Browsing

Minimal monochrome browser built on Electron (Chromium). DuckDuckGo is the default search.

## Project layout

```
main.js              window, shortcuts, downloads, permissions, ad blocker, VPN, updates, saved data
preload.js           the safe bridge between the window and main.js
guest-preload.js     runs inside every web page (Chrome compatibility, ad hiding, home screen bridge)
servers.json         VPN server list (the VPN is currently marked work in progress)
src/
  index.html         the browser window
  internal.html      the new tab page, error page and sticker editor
  js/app.js          all of the window's behaviour (see the table of contents at the top)
  css/
    theme.css        colours, font, scrollbars
    style.css        tab bar, toolbar, address bar, menu
    dock.css         tab bar position (top, bottom, left, right), segmented controls
    settings.css     the settings sheet and its controls
    polish.css       panels, animations, pen, ad blocker, VPN notice
build/               installer icons (icon.png, icon.ico)
logo/                logo files
.github/workflows/   release.yml (builds and publishes a release) and build.yml (manual or tag build)
```

## Shortcuts
Ctrl+T, Ctrl+W, Ctrl+R, Ctrl+L, Ctrl+Tab, Alt+Left, Alt+Right.

## Building a Windows installer
Double-click `build-windows.bat`, or push to `main` and let the "Build and Release" workflow do it.
The version in `package.json` decides the release number.
