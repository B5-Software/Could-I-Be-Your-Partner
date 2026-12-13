# CIBYP terminal and graphical commands. Overwrite CIBYP npm symlinks cleanly; preserve unrelated commands.
is_cibyp_npm_link() {
    case "$1" in
        *node_modules/cibyp/bin/cibyp*|*cibyp/npm/launcher-*) return 0 ;;
        *) return 1 ;;
    esac
}
for command in cibyp cibyp-tui cibyp-code cibyp-webui; do
    target='/opt/${sanitizedProductName}/resources/cli/'"$command"
    destination="/usr/bin/$command"
    if [ -e "$destination" ] || [ -L "$destination" ]; then
        existing=$(readlink "$destination" 2>/dev/null || true)
        if [ "$existing" != "$target" ] && ! is_cibyp_npm_link "$existing"; then
            echo "Cannot register $command: $destination is owned by another installation" >&2
            exit 1
        fi
    fi
    ln -sfn "$target" "$destination"
done
# Clean conflicting npm-managed desktop shortcut & cache for invoking user if present
invoking_home=""
if [ -n "${SUDO_USER:-}" ]; then
    invoking_home=$(getent passwd "$SUDO_USER" 2>/dev/null | cut -d: -f6 || true)
elif [ -n "${HOME:-}" ]; then
    invoking_home="$HOME"
fi
if [ -n "$invoking_home" ]; then
    npm_desktop="$invoking_home/.local/share/applications/cibyp.desktop"
    if [ -f "$npm_desktop" ] && grep -q "X-CIBYP-Managed=npm" "$npm_desktop" 2>/dev/null; then
        rm -f "$npm_desktop" 2>/dev/null || true
    fi
    if [ -d "$invoking_home/.cache/cibyp/npm" ]; then
        rm -rf "$invoking_home/.cache/cibyp/npm" 2>/dev/null || true
    fi
fi
