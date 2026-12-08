# Sourced by the scripts that reach the Muse server over ssh; it only defines a function.
#
# The server's address is not kept in this repository. It comes from the environment variable MUSE_SERVER_HOST or from the
# line `MUSE_SERVER_HOST=<server address>` in ~/.config/muse/server.env (another file: MUSE_SERVER_ENV). A script that has a
# setting for the whole ssh destination keeps honoring it and passes its value as the argument.
#
# muse_server_destination [full ssh destination]
#   Prints the destination when one is given, else root@<MUSE_SERVER_HOST>. Without any of them it prints how to set the
#   address on standard error and returns 2.
muse_server_destination() {
  local given="${1:-}" host="${MUSE_SERVER_HOST:-}" file="${MUSE_SERVER_ENV:-${HOME:-/nonexistent}/.config/muse/server.env}"
  if [ -n "$given" ]; then
    printf '%s\n' "$given"
    return 0
  fi
  if [ -z "$host" ] && [ -r "$file" ]; then
    host="$(sed -n 's/^MUSE_SERVER_HOST=//p' "$file" | tail -n 1)"
  fi
  host="${host//[[:space:]\"\']/}"
  if [ -z "$host" ]; then
    echo "The server address is not set. Export MUSE_SERVER_HOST=<server address>, or put the line MUSE_SERVER_HOST=<server address> in $file (the script logs in as root; to log in as someone else, set the script's full ssh destination variable instead)." >&2
    return 2
  fi
  printf 'root@%s\n' "$host"
}
