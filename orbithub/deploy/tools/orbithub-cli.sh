#!/usr/bin/env bash
# =============================================================================
# orbithub-cli - run the orbithub admin CLI as the app user, in the current release
#
#   sudo orbithub-cli create-admin admin                  # prints a generated password
#   sudo orbithub-cli reset-password admin
#   sudo orbithub-cli grant ali citamate 2026-12-31 2     # access until that date, 2 devices
#   sudo orbithub-cli grant ali proxydeck never 1
#   sudo orbithub-cli users
#   sudo orbithub-cli maintenance
# =============================================================================
SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." && pwd)"
# shellcheck source=../lib/common.sh
source "$SCRIPT_DIR/lib/common.sh" || { echo "Cannot load $SCRIPT_DIR/lib/common.sh" >&2; exit 1; }
trap - ERR
require_root "$@"
load_config
[[ -L "$CURRENT_LINK" ]] || die "Nothing deployed yet - run: sudo orbithub-deploy"
cd "$CURRENT_LINK" && exec sudo -u "$APP_USER" -H node src/cli.js "$@"
