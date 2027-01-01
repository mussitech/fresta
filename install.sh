#!/bin/sh
# Installs Fresta on macOS or Linux, from the releases of https://github.com/mussitech/fresta.
# Nothing is opened or installed unless it matches the release's SHA256SUMS.txt. No sudo.
#
#   FRESTA_VERSION      a release, such as 1.1.0 (default: the latest)
#   FRESTA_INSTALL_DIR  an absolute path to put it in
#   FRESTA_PACKAGE      Linux only: "deb" or "appimage"
#
# Exit status 2: a .deb was saved and Fresta is NOT installed yet. Any other failure is 1 or a signal.
# The last line calls main, so a download of this script that was cut short runs nothing.

say() { printf '%s\n' "$*"; }
die() {
  printf 'Fresta was not installed: %s\n' "$*" >&2
  exit 1
}
need() {
  for tool in "$@"; do
    command -v "$tool" >/dev/null 2>&1 || die "this script needs $tool."
  done
}

# -q comes first: it keeps a ~/.curlrc from turning the checks of TLS off. A download under
# 1 KB a second for a minute has stalled, and ends.
secure_curl() {
  curl -q --proto '=https' --proto-redir '=https' --tlsv1.2 --connect-timeout 20 \
    --speed-limit 1024 --speed-time 60 --fail --show-error --location "$@"
}
fetch() { secure_curl "${3:---silent}" --output "$2" "$1"; }
latest_url() {
  secure_curl --silent --head --output /dev/null --write-out '%{url_effective}' "$repo/releases/latest"
}
proxy_hint='Behind a proxy, set HTTPS_PROXY.'

resolve_version() {
  version=${FRESTA_VERSION:-}
  if [ -z "$version" ]; then
    url=$(latest_url) || die "could not ask GitHub for the latest release. $proxy_hint"
    case $url in
      "$repo/releases/tag/"*) version=${url##*/} ;;
      *) die "GitHub did not name a latest release." ;;
    esac
  fi
  version=${version#v}
  case $version in
    *[!0-9.]* | .* | *. | *..* | *.*.*.*) ;;
    *.*.*) return ;;
  esac
  die "not a version such as 1.1.0."
}

# Downloads one file of the release into a private folder and checks it.
download() {
  name=$1
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/fresta.XXXXXX") || die "could not make a temporary folder."
  base=$repo/releases/download/v$version
  say "Downloading Fresta $version ($name)..."
  fetch "$base/SHA256SUMS.txt" "$tmp/SHA256SUMS.txt" || die "could not download SHA256SUMS.txt. $proxy_hint"
  fetch "$base/$name" "$tmp/$name" --progress-bar || die "could not download $name. $proxy_hint"

  want=$(awk -v name="$name" '
    { file = $NF; sub(/^\*/, "", file) }
    file == name {
      seen++
      if (length($1) == 64 && $1 !~ /[^0-9a-f]/ && ($0 == $1 "  " name || $0 == $1 " *" name)) sum = $1
    }
    END { if (seen != 1 || sum == "") exit 1; print sum }
  ' "$tmp/SHA256SUMS.txt") || die "SHA256SUMS.txt does not have exactly one good line for $name."
  if command -v sha256sum >/dev/null 2>&1; then
    got=$(sha256sum <"$tmp/$name")
  else
    need shasum
    got=$(shasum -a 256 <"$tmp/$name")
  fi
  [ "${got%% *}" = "$want" ] || die "$name does not match its checksum. Try again."
}

# Makes $dir and resolves it, then a private folder inside it: a rename from there is atomic.
open_dir() {
  case $dir in
    /*) ;;
    *) die "FRESTA_INSTALL_DIR must be an absolute path." ;;
  esac
  mkdir -p "$dir" || die "could not make $dir."
  dir=$(cd "$dir" && pwd -P) || die "could not open $dir."
  [ -w "$dir" ] || die "you cannot write to $dir. Choose another folder with FRESTA_INSTALL_DIR."
}
make_stage() { stage=$(mktemp -d "$dir/.fresta-install.XXXXXX") || die "could not write to $dir."; }

remove() { rm -rf "$1" || say "Could not remove $1. Delete it by hand." >&2; }

# Runs on every exit. An old app that was moved aside goes back if the new one is not in place.
cleanup() {
  status=$?
  if [ -n "$old" ] && [ -e "$old" ] && [ ! -e "$target" ]; then
    if ! mv "$old" "$target"; then
      say "Your previous Fresta is at $old" >&2
      stage=
    fi
  fi
  [ -z "$stage" ] || remove "$stage"
  [ -z "$tmp" ] || remove "$tmp"
  exit "$status"
}
catch_signals() {
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 131' QUIT
  trap 'exit 143' TERM
}

bundle_id() {
  /usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$1/Contents/Info.plist" 2>/dev/null || true
}

# $1 is where the program is. This person's Fresta is also found by its name: the AppImage mounts
# itself somewhere else, and macOS runs a translocated copy from a folder of its own. Another
# person's counts only when it runs from $1, as a shared /Applications allows. Letter case is
# ignored, as the disks of macOS do. The connectors that agents start are not the browser.
check_running() {
  processes=$(ps -A -ww -o uid=,args=) || die "could not tell whether Fresta is running."
  found=$(printf '%s\n' "$processes" | PROGRAM="$1" ME="$(id -u)" awk '
    {
      user = $1
      sub(/^ *[0-9]+ +/, "")
      line = tolower($0)
      program = tolower($1)
      sub(/.*\//, "", program)
      here = index(line, tolower(ENVIRON["PROGRAM"])) == 1
      if (index(line, "/app.asar/out/main/connector.js")) next
      if (user != ENVIRON["ME"]) { if (here) other = 1 }
      else if (here || program == "fresta" || program == "fresta.appimage") mine = 1
    }
    END { if (mine) print "mine"; else if (other) print "other" }
  ')
  case $found in
    mine) die "Fresta is running. Quit it and run this again." ;;
    other) die "Fresta is running: another person who uses this computer may have it open." ;;
  esac
}

# What is at $target may be replaced only if it is Fresta, and it is not running.
check_mac_target() {
  [ ! -L "$target" ] || die "$target is a link. Remove it, or choose another folder."
  [ -e "$target" ] || return 0
  [ "$(bundle_id "$target")" = tech.mussi.fresta ] || die "$target is not Fresta."
  [ -w "$target" ] || die "you cannot replace $target. An administrator installed it."
  check_running "$target/Contents/MacOS/Fresta"
}

install_mac() {
  need ditto ps
  # The one of macOS: another `xattr` first in PATH may not know `-r`.
  [ -x /usr/bin/xattr ] || die "this script needs /usr/bin/xattr."
  if [ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = 1 ]; then
    arch=arm64
  elif [ "$(uname -m)" = x86_64 ]; then
    arch=x64
  else
    die "there is no build for this Mac."
  fi

  dir=${FRESTA_INSTALL_DIR:-}
  if [ -z "$dir" ]; then
    # Replace the copy there is. Otherwise /Applications, if this user may write there.
    if [ -d "$HOME/Applications/Fresta.app" ]; then
      dir=$HOME/Applications
    elif [ -d /Applications/Fresta.app ] || [ -w /Applications ]; then
      dir=/Applications
    else
      dir=$HOME/Applications
    fi
  fi
  open_dir
  target=$dir/Fresta.app
  check_mac_target

  download "Fresta-mac-$arch.zip"
  make_stage
  ditto -x -k "$tmp/$name" "$stage" || die "could not unpack $name."
  app=$stage/Fresta.app
  [ "$(bundle_id "$app")" = tech.mussi.fresta ] || die "$name does not hold Fresta."
  # curl does not mark what it downloads. This is the mark of a download moved to Applications,
  # so that macOS still checks the app and asks you before its first start.
  /usr/bin/xattr -r -w com.apple.quarantine "0181;$(printf '%x' "$(date +%s)");Fresta install.sh;" "$app" ||
    die "could not mark the app for the check of macOS."

  check_mac_target
  # No interruption between the two renames.
  trap '' HUP INT QUIT TERM
  if [ -e "$target" ]; then
    old=$stage/old.app
    mv "$target" "$old" || die "could not move the old app aside."
  fi
  mv "$app" "$target" || die "could not move the new app into $dir."
  catch_signals

  say "Fresta $version is in $target"
  say "It is not signed by Apple, so macOS blocks the first start:"
  say "  1. Open Fresta. When macOS says that it could not verify the app, press Done."
  say "  2. In System Settings, Privacy & Security, press Open Anyway next to Fresta."
  say "If the Keychain asks, choose Always Allow. Then reconnect agents that were open."
}

# Puts the checked download at $target in one rename.
place() {
  if [ -L "$target" ] || [ -d "$target" ]; then die "$target is a link or a folder."; fi
  make_stage
  mv "$tmp/$name" "$stage/$name" || die "could not write to $dir."
  chmod "$1" "$stage/$name"
  mv -f "$stage/$name" "$target" || die "could not write $target."
}

userns_restriction() { cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null; }

# The first test is that of the launcher of the AppImage: where it fails, the launcher turns the
# sandbox off, and Fresta does not run without it. An AppArmor profile may let `unshare` pass on a
# system that still restricts other programs, so the restriction is read too.
has_sandbox() { [ "$(userns_restriction)" != 1 ] && unshare -Ur true 2>/dev/null; }

download_dir() {
  found=
  if command -v xdg-user-dir >/dev/null 2>&1; then found=$(xdg-user-dir DOWNLOAD) || found=; fi
  printf '%s\n' "${found:-$HOME/Downloads}"
}

install_linux() {
  [ "$(uname -m)" = x86_64 ] || die "there is only an x86_64 build for Linux."
  package=${FRESTA_PACKAGE:-}
  if [ -z "$package" ]; then
    if command -v apt-get >/dev/null 2>&1; then package=deb; else package=appimage; fi
  fi
  case $package in
    deb)
      dir=${FRESTA_INSTALL_DIR:-$(download_dir)}
      open_dir
      target=$dir/Fresta-linux-amd64.deb
      download Fresta-linux-amd64.deb
      place 644
      say "Checked and saved. Fresta is NOT installed yet: a .deb needs the administrator."
      say "Quit Fresta and run:"
      say "  sudo apt install '$target'"
      if has_sandbox; then
        say "Or, without sudo, run this script again with FRESTA_PACKAGE=appimage."
        say "Agents cannot connect to the AppImage."
      fi
      exit 2
      ;;
    appimage)
      need ps
      has_sandbox || die "this system does not let the AppImage make its sandbox, and Fresta does not \
run without it. Use the .deb, on Debian or Ubuntu: FRESTA_PACKAGE=deb."
      dir=${FRESTA_INSTALL_DIR:-$HOME/.local/bin}
      open_dir
      target=$dir/Fresta.AppImage
      check_running "$target"
      download Fresta-linux-x86_64.AppImage
      check_running "$target"
      place 755
      say "Fresta $version is at $target"
      say "Start it with that path. If it does not start, your system may lack FUSE (libfuse2)."
      say "Agents cannot connect to the AppImage: use the .deb for that."
      ;;
    *) die "FRESTA_PACKAGE must be deb or appimage." ;;
  esac
}

main() {
  set -eu
  export LC_ALL=C
  unset CDPATH
  repo=https://github.com/mussitech/fresta
  tmp='' stage='' old='' target=''
  trap cleanup EXIT
  catch_signals

  [ "$(id -u)" -ne 0 ] || die "run this as yourself, without sudo."
  need curl awk mktemp uname
  resolve_version
  case $(uname -s) in
    Darwin) install_mac ;;
    Linux) install_linux ;;
    *) die "this script is for macOS and Linux. On Windows use install.ps1." ;;
  esac
}

main
