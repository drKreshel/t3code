#!/usr/bin/env bash
# Build and install the stable (daily-driver) T3 Code app from this fork.
#
# Three instances live side by side:
#   stable  /Applications/T3 Code (Beta).app  data ~/.t3/userdata   profile ~/Library/Application Support/t3code-v2
#   dev     `vp run dev:desktop` in the dev checkout, data ~/.t3/dev, profile .../t3code-dev
#   build   a script-owned git worktree (T3_STABLE_DIR) that only this script touches
#
# The stable app keeps the upstream name and app id, so it takes over the old
# Alpha install and its data. Local builds carry no update feed: the app only
# changes when you run `build` + `install` (or `ship`) here.
set -euo pipefail

# Homebrew's rustup is keg-only; the desktop build needs its cargo.
for rust_bin in /opt/homebrew/opt/rustup/bin "$HOME/.cargo/bin"; do
  [ -d "$rust_bin" ] && PATH="$rust_bin:$PATH"
done
export PATH

STABLE_DIR="${T3_STABLE_DIR:-$HOME/Code/projects/t3-code-stable}"
APP_NAME="T3 Code (Beta).app"
APP_PATH="/Applications/$APP_NAME"
# Names earlier builds installed under. The same app id and data, so install
# replaces them and treats them as the previous app.
LEGACY_APP_NAMES=("T3 Code (Alpha).app")
ALL_APP_PATHS=("$APP_PATH")
for legacy_app in "${LEGACY_APP_NAMES[@]}"; do ALL_APP_PATHS+=("/Applications/$legacy_app"); done
APP_ID="com.t3tools.t3code"
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
DATA_DIR="$HOME/.t3/userdata"
PROFILE_DIR="$HOME/Library/Application Support/t3code-v2"
LEGACY_PROFILE_DIR="$HOME/Library/Application Support/t3code"
BACKUP_ROOT="$HOME/.t3/backups"
PREVIOUS_APP_DIR="$BACKUP_ROOT/previous-app"
INSTALLED_STAMP="$BACKUP_ROOT/INSTALLED"
KEEP_BACKUPS=1
RESTART_LOG="$BACKUP_ROOT/restart.log"
# Seconds a detached restart waits before quitting, so a chat that started it
# can finish its reply.
RESTART_DELAY="${T3_STABLE_RESTART_DELAY:-15}"
SCRIPT_PATH="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"

log() { printf '\033[1m==>\033[0m %s\n' "$*"; }
die() { printf '\033[31merror:\033[0m %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<EOF
Usage: $(basename "$0") <command>

  build [ref]   Build the app from a git ref (default: main) in $STABLE_DIR
  install       Back up chats + folders, then install the last build (quit T3 Code first)
  restart       Quit T3 Code, install the last build, and reopen it (safe to run from a chat)
  relaunch      Quit and reopen the installed app without installing (safe to run from a chat)
  ship [ref]    build, then restart
  backup        Back up chats (database) and folders/settings (app profile)
  rollback      Reinstall the app that was installed before the last install
  status        Show refs, the last build, and the installed app
EOF
}

# Fixed-string patterns for processes started from any stable bundle path.
app_process_patterns() {
  local path
  for path in "${ALL_APP_PATHS[@]}"; do printf -- '-e\n%s/Contents/MacOS/\n' "$path"; done
}

stable_app_running() {
  # Detection only: never kill by pattern. Fixed-string match, since the
  # app name contains regex characters.
  local patterns=()
  while IFS= read -r line; do patterns+=("$line"); done < <(app_process_patterns)
  ps -axo command= | grep -F "${patterns[@]}" | grep -vqF "grep -F"
}

# PIDs of running T3 Code processes started from an /Applications path.
# Detection only, like stable_app_running.
stable_app_pids() {
  local patterns=()
  while IFS= read -r line; do patterns+=("$line"); done < <(app_process_patterns)
  ps -axo pid=,command= | grep -F "${patterns[@]}" | grep -vF "grep -F" | awk '{print $1}'
}

# Stable bundles currently in /Applications, current name first.
installed_app_paths() {
  local path
  for path in "${ALL_APP_PATHS[@]}"; do
    if [ -d "$path" ]; then printf '%s\n' "$path"; fi
  done
}

# Moves every bundle kept for rollback back into /Applications.
restore_previous_apps() {
  local previous
  for previous in "$PREVIOUS_APP_DIR"/*.app; do
    if [ -d "$previous" ]; then mv "$previous" /Applications/; fi
  done
}

# A process keeps the bundle it launched from even after that bundle is moved,
# so an app relaunched mid-install runs the old build from the rollback copy
# while its command still names /Applications.
stable_app_runs_previous_build() {
  local pid
  for pid in $(stable_app_pids); do
    if lsof -p "$pid" 2>/dev/null | grep -qF "$PREVIOUS_APP_DIR/"; then
      return 0
    fi
  done
  return 1
}

QUIT_REPLY_SECONDS=10

# Sends Quit and logs why it was refused; the reply is otherwise lost. An app that does not
# answer holds the request for two minutes by default, which stretched quit_app's 90 seconds to nine.
ask_app_to_quit() {
  local reply
  reply="$(osascript -e "with timeout of $QUIT_REPLY_SECONDS seconds" \
    -e "tell application id \"$APP_ID\" to quit" -e "end timeout" 2>&1)" ||
    log "Quit request refused: ${reply:-no reply}"
}

# The main executable, matched on its exact path, never on a name pattern. The backend
# runs the same binary as its child, so only a process launchd started counts.
stable_app_main_pids() {
  local executable="$APP_PATH/Contents/MacOS/${APP_NAME%.app}"
  ps -axo pid=,ppid=,comm= | awk -v exe="$executable" '{ pid = $1; ppid = $2; sub(/^[ ]*[0-9]+[ ]+[0-9]+[ ]+/, ""); if ($0 == exe && ppid == 1) print pid }'
}

# The backend owns the databases. It is a child of the main process and runs the same binary.
stable_app_backend_running() {
  local executable="$APP_PATH/Contents/MacOS/${APP_NAME%.app}"
  ps -axo ppid=,comm= | awk -v exe="$executable" -v main="$1" '{ ppid = $1; sub(/^[ ]*[0-9]+[ ]+/, ""); if ($0 == exe && ppid == main) found = 1 } END { exit !found }'
}

# After its backend shut down cleanly, the main process has stayed alive with no windows,
# which left no app at all. Nothing is left to save then, so end that exact process.
kill_app_without_backend() {
  local pid
  for pid in $(stable_app_main_pids); do
    if stable_app_backend_running "$pid"; then continue; fi
    log "T3 Code's backend has stopped but its main process ($pid) has not; ending it"
    kill -KILL "$pid" 2>/dev/null || true
  done
}

quit_app() {
  stable_app_running || return 0
  log "Quitting T3 Code"
  ask_app_to_quit
  local waited=0 backendless=0 pid
  while stable_app_running && [ "$waited" -lt 90 ]; do
    sleep 1
    waited=$((waited + 1))
    # A quit that stalls on shutdown exits on a repeated Quit (DesktopLifecycle's
    # escape hatch); a single Quit left it hanging until this gave up.
    if [ $((waited % 20)) -eq 0 ] && stable_app_running; then
      log "T3 Code is still quitting after ${waited}s; asking again"
      ask_app_to_quit
    fi
    # Quit has gone unanswered on some nights; SIGTERM takes the app's own graceful shutdown path.
    if [ "$waited" -eq 60 ] && stable_app_running; then
      for pid in $(stable_app_main_pids); do
        log "T3 Code ignored Quit; sending SIGTERM to its main process ($pid)"
        kill -TERM "$pid" 2>/dev/null || true
      done
    fi
    pid="$(stable_app_main_pids | head -1)"
    if [ -n "$pid" ] && ! stable_app_backend_running "$pid"; then
      backendless=$((backendless + 1))
    else
      backendless=0
    fi
    if [ "$backendless" -eq 20 ]; then kill_app_without_backend; fi
  done
  ! stable_app_running
}

require_app_quit() {
  if stable_app_running; then
    die "T3 Code is running. Quit it (⌘Q), then run this again."
  fi
}

latest_zip() {
  ls -t "$STABLE_DIR"/release/*.zip 2>/dev/null | head -1 || true
}

cmd_build() {
  local ref="${1:-main}"
  [ -d "$STABLE_DIR/.git" ] || [ -f "$STABLE_DIR/.git" ] ||
    die "No build worktree at $STABLE_DIR. Create it with: git worktree add --detach $STABLE_DIR main"
  command -v cargo >/dev/null || die "Rust is required for the desktop build: brew install rustup && $(brew --prefix rustup 2>/dev/null)/bin/rustup default stable"
  local sha
  sha="$(git -C "$STABLE_DIR" rev-parse --verify "$ref^{commit}")" || die "Unknown ref: $ref"
  log "Checking out $ref ($(git -C "$STABLE_DIR" log --oneline -1 "$sha"))"
  # This worktree is script-owned: local edits here are discarded on purpose.
  git -C "$STABLE_DIR" checkout --quiet --force --detach "$sha"
  git -C "$STABLE_DIR" clean -fdq
  log "Installing dependencies"
  (cd "$STABLE_DIR" && pnpm install --frozen-lockfile)
  log "Building the desktop app (takes a few minutes)"
  rm -rf "$STABLE_DIR/release"
  # Agent chats can inherit a TMPDIR under $HOME, where ~/node_modules fails the bundle self-check.
  (cd "$STABLE_DIR" && TMPDIR="$(getconf DARWIN_USER_TEMP_DIR)" T3CODE_APPLE_SPEECH_OPTIONAL=1 pnpm exec vp run dist:desktop:dmg)
  # The build runner can exit 0 after a failed step, so check for the artifact itself.
  compgen -G "$STABLE_DIR/release/*.zip" >/dev/null || die "The desktop build produced no app; see the output above."
  printf '%s %s\n' "$sha" "$ref" >"$STABLE_DIR/release/BUILT_FROM"
  log "Built: $(latest_zip)"
  log "Next: quit T3 Code (⌘Q), then run: $0 install"
}

cmd_backup() {
  local dir
  dir="$BACKUP_ROOT/$(date +%Y%m%d-%H%M%S)"
  local file needed_kb=0 free_kb
  for file in state.sqlite statev2.sqlite fork.sqlite; do
    [ -f "$DATA_DIR/$file" ] && needed_kb=$((needed_kb + $(du -k "$DATA_DIR/$file" | cut -f1)))
  done
  mkdir -p "$BACKUP_ROOT"
  free_kb="$(df -k "$BACKUP_ROOT" | awk 'NR == 2 { print $4 }')"
  # The rotation below deletes older backups anyway; when short on room, do it first. A failed
  # backup still installs nothing, so the live data stays the copy that matters.
  if [ "$free_kb" -lt $((needed_kb + needed_kb / 10)) ]; then
    local old
    for old in $(ls -1d "$BACKUP_ROOT"/[0-9]*-[0-9]* 2>/dev/null | grep -E '/[0-9]{8}-[0-9]{6}$'); do
      log "Low on disk space; removing the older backup $old first"
      rm -rf "${old:?}"
    done
    free_kb="$(df -k "$BACKUP_ROOT" | awk 'NR == 2 { print $4 }')"
  fi
  # VACUUM INTO writes a full copy; with too little room it fails midway and leaves half a backup.
  if [ "$free_kb" -lt $((needed_kb + needed_kb / 10)) ]; then
    log "Not enough disk space to back up chats: need about $((needed_kb / 1048576 + 1)) GB, $((free_kb / 1048576)) GB free; nothing was installed."
    return 1
  fi
  mkdir -p "$dir"
  for file in state.sqlite statev2.sqlite fork.sqlite; do
    if [ -f "$DATA_DIR/$file" ]; then
      # VACUUM INTO is a consistent snapshot even while a server has the file open.
      local source="$DATA_DIR/$file"
      # A closed, checkpointed WAL database needs no journal/lock files. Avoid
      # creating those beside the source during the stopped-app backup.
      if ! stable_app_running && [ ! -s "$DATA_DIR/$file-wal" ]; then
        source="file:$source?mode=ro&immutable=1"
      fi
      if ! sqlite3 -readonly "$source" "VACUUM INTO '$dir/$file'"; then
        # A copy can fail on a sound file (it read as "malformed" once, then checked clean).
        # Say whether the live database is damaged, and copy again only when it is not.
        rm -f "$dir/$file"
        log "Copying $file failed; checking it for damage (this can take minutes)"
        local check
        check="$(sqlite3 -readonly "$source" "PRAGMA quick_check" 2>&1)" || true
        if [ "$check" != ok ]; then
          log "$file failed SQLite's integrity check; the live database is damaged; nothing was installed:"
          printf '%s\n' "$check" | head -5
          rm -rf "${dir:?}"
          return 2
        fi
        log "$file passed SQLite's integrity check; copying it again"
        if ! sqlite3 -readonly "$source" "VACUUM INTO '$dir/$file'"; then
          log "Backup failed for $file, though the live database is not damaged; nothing was installed."
          rm -rf "${dir:?}"
          return 1
        fi
      fi
    fi
  done
  for file in settings.json client-settings.json keybindings.json; do
    if [ -f "$DATA_DIR/$file" ]; then
      cp "$DATA_DIR/$file" "$dir/" || return 1
    fi
  done
  # Folders live in the app profile's localStorage; copy it only while the app is quit.
  if [ -d "$PROFILE_DIR/Local Storage" ] && ! stable_app_running; then
    cp -R "$PROFILE_DIR/Local Storage" "$dir/Local Storage" || return 1
  fi
  if [ -d "$LEGACY_PROFILE_DIR/Local Storage" ] && ! stable_app_running; then
    cp -R "$LEGACY_PROFILE_DIR/Local Storage" "$dir/Legacy Local Storage" || return 1
  fi
  log "Backed up to $dir"
  # Keep the newest timestamped backups; named backups are left alone.
  ls -1d "$BACKUP_ROOT"/[0-9]*-[0-9]* 2>/dev/null | grep -E '/[0-9]{8}-[0-9]{6}$' |
    sort -r | tail -n +$((KEEP_BACKUPS + 1)) | while read -r old; do rm -rf "$old"; done
}

cmd_install() {
  local zip
  zip="$(latest_zip)"
  [ -n "$zip" ] || die "No build found. Run: $0 build"
  require_app_quit
  local backup_status=0
  cmd_backup || backup_status=$?
  if [ "$backup_status" -eq 2 ]; then
    printf '\033[31merror:\033[0m %s\n' "A database is damaged; nothing was installed." >&2
    exit 2
  fi
  [ "$backup_status" -eq 0 ] || die "Backup failed; nothing was installed."
  # The backup takes a while; if T3 Code was reopened meanwhile, moving its
  # bundle aside would leave the old build running after the install.
  if stable_app_running; then
    if [ "${T3_STABLE_DETACHED:-}" = 1 ]; then
      quit_app || die "T3 Code was reopened during the backup and did not quit; nothing was installed."
    else
      die "T3 Code was reopened during the backup; nothing was installed. Quit it and run this again."
    fi
  fi
  local installed
  installed="$(installed_app_paths)"
  if [ -n "$installed" ]; then
    log "Keeping the current app for rollback"
    rm -rf "$PREVIOUS_APP_DIR"
    mkdir -p "$PREVIOUS_APP_DIR"
    while IFS= read -r path; do mv "$path" "$PREVIOUS_APP_DIR/"; done <<<"$installed"
  fi
  log "Installing $(basename "$zip")"
  ditto -x -k "$zip" /Applications/
  [ -d "$APP_PATH" ] || die "The build did not contain $APP_NAME"
  xattr -dr com.apple.quarantine "$APP_PATH" 2>/dev/null || true
  {
    printf 'installed %s\n' "$(date '+%Y-%m-%d %H:%M:%S')"
    cat "$STABLE_DIR/release/BUILT_FROM" 2>/dev/null || true
  } >"$INSTALLED_STAMP"
  log "Installed. Open T3 Code as usual."
}

notify() {
  osascript -e "display notification \"$1\" with title \"T3 Code\"" >/dev/null 2>&1 || true
}

# Runs this script again as a one-shot launchd job. A forked child died with the chat that
# started it when T3 Code quit; a launchd job belongs to no app or session.
RESTART_JOB_LABEL="dev.t3code.fork.stable-restart"
detach_restart() {
  mkdir -p "$BACKUP_ROOT"
  local plist="$BACKUP_ROOT/restart-job.plist"
  write_job_plist "$plist" "$RESTART_JOB_LABEL" "$SCRIPT_PATH" "${1:-restart}" "$RESTART_LOG"
  launchctl bootout "gui/$(id -u)/$RESTART_JOB_LABEL" >/dev/null 2>&1 || true
  launchctl bootstrap "gui/$(id -u)" "$plist"
}

xml_escape() { sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' <<<"$1"; }

# A one-shot job: runs `bash <script> <command>` once, logs to <log>, never restarts.
write_job_plist() {
  local plist="$1" label="$2" script="$3" command="$4" log="$5"
  {
    printf '%s\n' '<?xml version="1.0" encoding="UTF-8"?>'
    printf '%s\n' '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">'
    printf '%s\n' '<plist version="1.0"><dict>'
    printf '  <key>Label</key><string>%s</string>\n' "$(xml_escape "$label")"
    printf '  <key>ProgramArguments</key><array><string>/bin/bash</string><string>%s</string><string>%s</string></array>\n' \
      "$(xml_escape "$script")" "$(xml_escape "$command")"
    printf '  <key>EnvironmentVariables</key><dict>\n'
    printf '    <key>T3_STABLE_DETACHED</key><string>1</string>\n'
    printf '    <key>PATH</key><string>%s</string>\n' "$(xml_escape "$PATH")"
    printf '    <key>HOME</key><string>%s</string>\n' "$(xml_escape "$HOME")"
    printf '  </dict>\n'
    printf '  <key>StandardOutPath</key><string>%s</string>\n' "$(xml_escape "$log")"
    printf '  <key>StandardErrorPath</key><string>%s</string>\n' "$(xml_escape "$log")"
    printf '%s\n' '  <key>RunAtLoad</key><true/>' '  <key>KeepAlive</key><false/>' '</dict></plist>'
  } >"$plist"
}

# The app keeps the Mac awake only while it runs. An idle Mac then sleeps in the middle of a long
# backup, and T3 Code stays closed until somebody wakes it.
keep_mac_awake() { caffeinate -i -s -w $$ & }

cmd_restart() {
  [ -n "$(latest_zip)" ] || die "No build found. Run: $0 build"
  if [ "${T3_STABLE_DETACHED:-}" != 1 ]; then
    detach_restart
    log "In ${RESTART_DELAY}s T3 Code quits, installs $(basename "$(latest_zip)"), and reopens."
    log "Progress: $RESTART_LOG"
    return
  fi
  echo "---- restart $(date '+%Y-%m-%d %H:%M:%S')"
  # Leave a trace if anything below ends the script early.
  trap 'echo "restart exited with status $? (last command: $BASH_COMMAND) at $(date +%T)"' EXIT
  keep_mac_awake
  sleep "$RESTART_DELAY"
  if ! quit_app; then
    notify "Update cancelled: T3 Code did not quit."
    die "T3 Code did not quit within 90s; nothing was installed."
  fi
  local result="Updated and reopened."
  local installed=false
  if (cmd_install); then
    installed=true
  else
    if [ $? -eq 2 ]; then
      result="Update cancelled: a T3 Code database failed its integrity check. Nothing was installed. See $RESTART_LOG"
    else
      result="Update failed; the previous app was kept. See $RESTART_LOG"
    fi
    # Install moves the old app aside before unpacking; put it back if needed.
    if [ -z "$(installed_app_paths)" ]; then
      restore_previous_apps
    fi
  fi
  # Reopen before notifying: getting the app back is the part that matters.
  if ! reopen_app; then
    if [ "$installed" = true ]; then
      result="Installed, but T3 Code did not reopen. Open it from Applications."
    else
      result="T3 Code did not reopen; open it from Applications. $result"
    fi
  fi
  log "$result"
  notify "$result"
}

reopen_app() {
  # The current name, or the previous app a failed install put back.
  local app
  app="$(installed_app_paths | head -1)"
  [ -n "$app" ] || return 1
  # A freshly unpacked bundle may not be registered with Launch Services yet.
  "$LSREGISTER" -f "$app" >/dev/null 2>&1 || true
  local attempt
  for attempt in 1 2 3; do
    log "Reopening T3 Code (attempt $attempt)"
    # Launch Services can still remember the instance that has just quit.
    # `open` hands the app this script's environment, and a chat's shell sets
    # ELECTRON_RUN_AS_NODE, which starts the app as plain Node with no window.
    # Launch it with a login-like environment instead, as the Dock would.
    env -i HOME="$HOME" USER="$USER" LOGNAME="${LOGNAME:-$USER}" TMPDIR="${TMPDIR:-/tmp}" \
      PATH="/usr/bin:/bin:/usr/sbin:/sbin" LANG="${LANG:-en_US.UTF-8}" \
      open -n "$app" || log "open exited with status $?"
    sleep 5
    if stable_app_runs_previous_build; then
      # The old instance holds the single-instance lock, so the new one exits.
      log "The previous build is still running; quitting it"
      quit_app || return 1
      continue
    fi
    if stable_app_running; then
      log "T3 Code is running"
      return 0
    fi
  done
  return 1
}

# Quits and reopens the installed app without installing anything.
cmd_relaunch() {
  if [ "${T3_STABLE_DETACHED:-}" != 1 ]; then
    detach_restart relaunch
    log "In ${RESTART_DELAY}s T3 Code quits and reopens."
    log "Progress: $RESTART_LOG"
    return
  fi
  echo "---- relaunch $(date '+%Y-%m-%d %H:%M:%S')"
  trap 'echo "relaunch exited with status $? (last command: $BASH_COMMAND) at $(date +%T)"' EXIT
  keep_mac_awake
  sleep "$RESTART_DELAY"
  if ! quit_app; then
    notify "Relaunch cancelled: T3 Code did not quit."
    die "T3 Code did not quit within 90s."
  fi
  local backup_status=0
  cmd_backup || backup_status=$?
  [ "$backup_status" -eq 0 ] || log "Backup failed; reopening anyway."
  local result="Reopened."
  reopen_app || result="T3 Code did not reopen. Open it from Applications."
  if [ "$backup_status" -eq 2 ]; then
    result="$result A T3 Code database failed its integrity check. See $RESTART_LOG"
  fi
  log "$result"
  notify "$result"
}

cmd_ship() {
  cmd_build "$@"
  cmd_restart
}

cmd_rollback() {
  compgen -G "$PREVIOUS_APP_DIR/*.app" >/dev/null || die "No previous app to roll back to."
  require_app_quit
  local swap="$BACKUP_ROOT/rollback-swap"
  rm -rf "$swap" && mkdir -p "$swap"
  local installed
  installed="$(installed_app_paths)"
  if [ -n "$installed" ]; then
    while IFS= read -r path; do mv "$path" "$swap/"; done <<<"$installed"
  fi
  restore_previous_apps
  rm -rf "$PREVIOUS_APP_DIR" && mv "$swap" "$PREVIOUS_APP_DIR"
  log "Rolled back. Run rollback again to switch back."
}

cmd_status() {
  local repo
  repo="$(git -C "$STABLE_DIR" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
  echo "build worktree:  $STABLE_DIR"
  [ -n "$repo" ] && {
    echo "  main:          $(git -C "$STABLE_DIR" log --oneline -1 main 2>/dev/null)"
    echo "  upstream/main: $(git -C "$STABLE_DIR" log --oneline -1 upstream/main 2>/dev/null)"
    echo "  checked out:   $(git -C "$STABLE_DIR" log --oneline -1 HEAD)"
  }
  echo "last build:      $(latest_zip || true) $(cat "$STABLE_DIR/release/BUILT_FROM" 2>/dev/null || true)"
  local installed
  installed="$(installed_app_paths)"
  if [ -n "$installed" ]; then
    while IFS= read -r path; do
      echo "installed app:   $path $(defaults read "$path/Contents/Info.plist" CFBundleShortVersionString 2>/dev/null)"
    done <<<"$installed"
  else
    echo "installed app:   none"
  fi
  [ -f "$INSTALLED_STAMP" ] && sed 's/^/                 /' "$INSTALLED_STAMP"
  stable_app_running && echo "running:         yes" || echo "running:         no"
}

case "${1:-}" in
  build) shift; cmd_build "$@" ;;
  install) cmd_install ;;
  restart) cmd_restart ;;
  relaunch) cmd_relaunch ;;
  ship) shift; cmd_ship "$@" ;;
  backup) cmd_backup ;;
  rollback) cmd_rollback ;;
  status) cmd_status ;;
  *) usage; exit 1 ;;
esac
