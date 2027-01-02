#!/bin/bash
# As root on the runner. Installs the release's .deb, then updates it twice through the update card's
# own command. usage: proof.sh <node> <folder with the artifact> <fixed|control> [sha256]
set -u -o pipefail
here=$(cd "$(dirname "$0")" && pwd)
node=$1
artifact=$2
build=$3
sha=${4:-}
failed=0

log() { echo "== $*"; }
die() { echo "ABORT: $*"; evidence; exit 2; }
check() { # check <name> <command...>
  local name=$1
  shift
  if "$@"; then echo "PASS [$name]"; else echo "FAIL [$name]"; failed=$((failed + 1)); fi
}
same() { [ "$1" = "$2" ]; }
differs() { [ "$1" != "$2" ]; }

evidence() {
  echo "--- polkit and pkexec"
  journalctl --no-pager -o cat --since "$since" | grep -E 'ALLOWED|COMMAND=/bin/bash' | cut -c1-300
  echo "--- apparmor denials"
  journalctl -k --no-pager -o cat --since "$since" | grep -E 'apparmor="DENIED"' | tail -10
  echo "--- fresta"
  tail -30 /tmp/fresta.log
}

pids() { # every process running a file of /opt/Fresta, replaced files included
  local p
  for p in /proc/[0-9]*; do
    case "$(readlink "$p/exe" 2>/dev/null)" in /opt/Fresta/*) echo "${p#/proc/}" ;; esac
  done
}
mains() { # Fresta's browser processes
  local p
  for p in $(pids); do
    case "$(readlink "/proc/$p/exe" 2>/dev/null)" in
      /opt/Fresta/fresta*) tr '\0' '\n' <"/proc/$p/cmdline" | grep -q -e '--type=' || echo "$p" ;;
    esac
  done
}
restarters() { pgrep -af '^/bin/bash -p -c pid=' || true; }
label() { tr -d '\0' <"/proc/$1/attr/current"; }
nnp() { awk '/^NoNewPrivs:/ {print $2}' "/proc/$1/status"; }
version() { dpkg-query -W -f='${Version}' fresta; }
ui() { "$node" "$here/cdp.js" ui "$1"; }
step() { ui 'window.browser.getState().then(s => s.update.step)' | tr -d '"'; }
tabs() { ui 'window.browser.getState().then(s => s.tabs.map(t => t.url).sort().join(" "))'; }
link_requests() { grep -c 'GET /start.html' /tmp/feed.log; }

wait_ui() {
  local i
  for ((i = 0; i < 150; i++)); do ui 1 >/dev/null 2>&1 && return 0; sleep 0.4; done
  return 1
}
wait_step() { # asks again while waiting: a check of the app's own may be under way
  local i
  for ((i = 0; i < 150; i++)); do
    [ "$(step)" = "$1" ] && return 0
    ui 'window.browser.run({type:"check-updates"}); 1' >/dev/null
    sleep 2
  done
  return 1
}

page_processes() { # one line per renderer of the main process $1; fails if any is not sandboxed
  local main=$1 p ok=0 count=0 seccomp user pid net
  for p in $(pids); do
    tr '\0' ' ' <"/proc/$p/cmdline" | grep -q -e '--type=renderer' || continue
    count=$((count + 1))
    seccomp=$(awk '/^Seccomp:/ {print $2}' "/proc/$p/status")
    user=$(readlink "/proc/$p/ns/user")
    pid=$(readlink "/proc/$p/ns/pid")
    net=$(readlink "/proc/$p/ns/net")
    echo "renderer $p Seccomp=$seccomp user=$user pid=$pid net=$net label=$(label "$p") no-sandbox-flag=$(tr '\0' ' ' <"/proc/$p/cmdline" | grep -c -e '--no-sandbox')"
    [ "$seccomp" = 2 ] && [ "$pid" != "$(readlink "/proc/$main/ns/pid")" ] &&
      [ "$net" != "$(readlink "/proc/$main/ns/net")" ] || ok=1
    tr '\0' ' ' <"/proc/$p/cmdline" | grep -q -e '--no-sandbox' && ok=1
  done
  echo "browser $main user=$(readlink "/proc/$main/ns/user") pid=$(readlink "/proc/$main/ns/pid") net=$(readlink "/proc/$main/ns/net") renderers=$count"
  [ "$count" -gt 0 ] && [ "$ok" = 0 ]
}

since=$(date '+%Y-%m-%d %H:%M:%S')
log "system"
. /etc/os-release
echo "$PRETTY_NAME kernel=$(uname -r) virt=$(systemd-detect-virt) apparmor=$(cat /sys/module/apparmor/parameters/enabled)"
echo "apparmor_restrict_unprivileged_userns as found: $(sysctl -n kernel.apparmor_restrict_unprivileged_userns)"
sysctl -w kernel.apparmor_restrict_unprivileged_userns=1
echo "unprivileged_userns_clone=$(sysctl -n kernel.unprivileged_userns_clone 2>/dev/null)"

log "packages"
deb=$artifact/Fresta-linux-amd64.deb
echo "$(sha256sum "$deb")"
if [ -n "$sha" ]; then check sha256 same "$(sha256sum "$deb" | cut -d' ' -f1)" "$sha" || true; fi
[ "$failed" = 0 ] || die "not the release's package"
base=$(dpkg-deb -f "$deb" Version)
echo "base version=$base"
apt-get update -qq
apt-get install -y -qq xvfb polkitd pkexec python3 procps >/dev/null || die "tools"
cp "$deb" /tmp/release.deb
apt-get install -y -qq /tmp/release.deb >/tmp/apt.log 2>&1 || { tail -20 /tmp/apt.log; die "apt install"; }
echo "installed=$(version) pkexec=$(stat -c %a /usr/bin/pkexec) chrome-sandbox=$(stat -c %a /opt/Fresta/chrome-sandbox)"
echo "profile /etc/apparmor.d/fresta:"
cat /etc/apparmor.d/fresta
grep -E '^fresta ' /sys/kernel/security/apparmor/profiles

useradd -m owner
if sudo -u owner unshare --user --map-root-user true 2>/tmp/unshare.log; then
  echo "an ordinary program CAN make a user namespace"
  die "the restriction is not in effect"
fi
echo "an ordinary program cannot make a user namespace: $(cat /tmp/unshare.log)"

# The only change to the installed release: where it looks for updates.
printf 'provider: generic\nurl: http://127.0.0.1:8000\nupdaterCacheDirName: fresta-updater\n' >/tmp/app-update.yml
echo "release app-update.yml:"
cat /opt/Fresta/resources/app-update.yml
cp /tmp/app-update.yml /opt/Fresta/resources/app-update.yml

mkdir -p /srv/feed /tmp/pkgs
for v in 1.1.2 1.1.3; do
  rm -rf /tmp/x
  dpkg-deb -R "$deb" /tmp/x
  cp /tmp/app-update.yml /tmp/x/opt/Fresta/resources/app-update.yml
  python3 -I "$here/repack.py" /tmp/x "$base" "$v" || die "repack $v"
  dpkg-deb -Zgzip -z1 -b /tmp/x "/tmp/pkgs/$v.deb" >/dev/null || die "build $v"
done
feed() { rm -f /srv/feed/*.deb; python3 -I "$here/feed.py" "/tmp/pkgs/$1.deb" "$1" /srv/feed; }
for page in start a b; do echo "<title>$page</title>$page" >/srv/feed/$page.html; done
feed 1.1.2

cp "$here/rules.js" /etc/polkit-1/rules.d/00-proof.rules
systemctl restart polkit || die "polkit"
python3 -m http.server 8000 --bind 127.0.0.1 --directory /srv/feed >/tmp/feed.log 2>&1 &
uid=$(id -u owner)
install -d -o owner -m 700 "/run/user/$uid"
sudo -u owner Xvfb :99 >/tmp/xvfb.log 2>&1 &
sleep 2

log "start by hand, with a link"
: >/tmp/fresta.log
sudo -u owner -H env -i HOME=/home/owner USER=owner PATH=/usr/bin:/bin DISPLAY=:99 "XDG_RUNTIME_DIR=/run/user/$uid" \
  setsid /opt/Fresta/fresta --remote-debugging-port=9222 --user-data-dir=/home/owner/data http://127.0.0.1:8000/start.html \
  >>/tmp/fresta.log 2>&1 &
wait_ui || die "no window"
sleep 5
main=$(mains)
[ "$(echo "$main" | wc -w)" = 1 ] || die "mains: $main"
check "link opened by the hand start" same "$(link_requests)" 1
# The tabs of the start are closed: the link, so that only a second opening of it would ask for it again,
# and the blank one, which the app never saves.
ui 'window.browser.getState().then(async s => {
  await window.browser.run({type:"new-tab",url:"http://127.0.0.1:8000/a.html"})
  await window.browser.run({type:"new-tab",url:"http://127.0.0.1:8000/b.html"})
  for (const t of s.tabs) await window.browser.run({type:"close-tab",id:t.id})
  return 1 })' >/dev/null
sleep 4
hand_label=$(label "$main")
want_tabs=$(tabs)
echo "dpkg=$(version) pid=$main count=1 NoNewPrivs=$(nnp "$main") label=$hand_label"
echo "tabs=$want_tabs"
echo "link requests=$(link_requests)"
check "hand start NoNewPrivs 0" same "$(nnp "$main")" 0
check "hand start page sandbox" page_processes "$main"

second_updated=no
for v in 1.1.2 1.1.3; do
  log "update to $v (from pid $main)"
  old=$main
  old_tree=$(pids | tr '\n' ' ')
  feed "$v"
  if ! wait_step ready; then
    echo "step=$(step)"
    check "$v offered and downloaded" false
    break
  fi
  ui 'window.browser.run({type:"install-update"}); 1' >/dev/null
  result=timeout
  for ((i = 0; i < 180; i++)); do
    now=$(mains)
    if [ -n "$now" ] && [ "$now" != "$old" ] && ui 1 >/dev/null 2>&1; then result=restarted; break; fi
    if [ "$now" = "$old" ] && [ "$(step)" = by-hand ]; then result=by-hand; break; fi
    sleep 1
  done
  sleep 10
  main=$(mains)
  echo "result=$result dpkg=$(version) old=$old new=$(echo $main) step=$(step)"
  if [ "$result" != restarted ] || [ "$(echo "$main" | wc -w)" != 1 ]; then
    echo "processes: $(pids | tr '\n' ' ')"
    restarters
    check "$v: quit and came back by itself" false
    break
  fi
  survivors=$(for p in $old_tree; do pids | grep -x "$p"; done | tr '\n' ' ')
  echo "NoNewPrivs=$(nnp "$main") label=$(label "$main") exe=$(readlink "/proc/$main/exe")"
  echo "cmdline: $(tr '\0' ' ' <"/proc/$main/cmdline")"
  echo "tabs=$(tabs)"
  echo "link requests=$(link_requests)"
  echo "old processes alive: ${survivors:-none}"
  echo "restart processes: $(restarters | wc -l)"
  check "$v: dpkg version" same "$(version)" "$v"
  check "$v: old pid gone" test ! -e "/proc/$old"
  check "$v: exactly one Fresta" same "$(mains | wc -w)" 1
  check "$v: nothing of the old process tree left" same "$survivors" ""
  check "$v: tabs back" same "$(tabs)" "$want_tabs"
  check "$v: no extra request for the start's link" same "$(link_requests)" 1
  check "$v: NoNewPrivs 0" same "$(nnp "$main")" 0
  check "$v: AppArmor label as the hand start" same "$(label "$main")" "$hand_label"
  check "$v: page sandbox" page_processes "$main"
  check "$v: no restart process left" same "$(restarters)" ""
  # A check against a feed of the same number says `latest` only if the running app is the new one.
  check "$v: the running app is the new version" wait_step latest
  [ "$v" = 1.1.3 ] && [ "$(version)" = 1.1.3 ] && second_updated=yes
done

log "evidence"
evidence
log "result: build=$build failed-checks=$failed second-update=$second_updated"
if [ "$build" = control ]; then
  if [ "$second_updated" = yes ]; then echo "THE PROOF DOES NOT DISCRIMINATE: the old code updated twice"; exit 1; fi
  if [ "$(version)" != 1.1.2 ]; then echo "CONTROL INCONCLUSIVE: the first update did not happen"; exit 1; fi
  echo "control as expected: the old code installed the first update and not the second"
  exit 0
fi
[ "$failed" = 0 ] && [ "$second_updated" = yes ]
