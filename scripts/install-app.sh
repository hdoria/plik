#!/bin/sh
# Installs the built app in /Applications. Copying over a running app leaves
# it unable to quit normally, so it is closed first (after its replies end).
# A Tucano on the same Mac is another app, and stays as it is.
# The app is replaced whole: copying over it would keep files a newer build
# no longer has, and macOS then rejects the app's signature. The build is
# copied before the app closes, so a reopened app can't be swapped mid-copy.
# The old app is moved aside, not deleted, until the new one is in its place:
# stopped halfway, it goes back.
# Both wait under hidden names: a search of the Mac would list the app, and the
# helpers inside it, under any other name it saw in this folder.
# The app was PopOS.app before. It is the same app, with the same data, so it
# is closed too, and goes once Plik.app is in its place.
set -e
APP=/Applications/Plik.app
OLD=/Applications/PopOS.app
BUILT="$HOME/Library/Caches/popos/dist/mac-arm64/Plik.app"
STAGED="/Applications/.Plik.installing.app"
PREVIOUS="/Applications/.Plik.previous.app"
running() { pgrep -f "$APP/Contents/MacOS/Plik\$" >/dev/null || pgrep -f "$OLD/Contents/MacOS/PopOS\$" >/dev/null; }
finish() {
  if [ ! -e "$APP" ] && [ -d "$PREVIOUS" ]; then mv "$PREVIOUS" "$APP"; fi
  rm -rf "$STAGED"
}
trap finish EXIT
rm -rf "$STAGED"
ditto "$BUILT" "$STAGED"
if running; then
  echo "Closing the running app…"
  osascript -e 'with timeout of 20 seconds' -e 'tell application id "br.com.popcode.popos.desktop" to quit' -e 'end timeout' >/dev/null 2>&1 || true
  for _ in $(seq 1 30); do running || break; sleep 1; done
  if running; then echo "The app did not close. Quit it with ⌘Q and run this again." >&2; exit 1; fi
fi
if [ -d "$APP" ]; then
  rm -rf "$PREVIOUS"
  mv "$APP" "$PREVIOUS"
fi
mv "$STAGED" "$APP"
rm -rf "$PREVIOUS"
# The names used before, with what an install stopped halfway left under them.
rm -rf "$OLD" "$OLD.installing" "$OLD.previous" /Applications/.PopOS.installing.app /Applications/.PopOS.previous.app
echo "Installed in $APP"
