// Copying a file or folder from another machine to this computer's Downloads, through
// `hc exec --on` (it prints exactly what the program wrote, bytes included). One `hc exec`
// keeps only the first 8 MiB of what the program wrote, so the copy comes over in pieces.

/**
 * sh -c DOWNLOAD_SH deck <machine> <path> <1: folder, 0: file> <downloads folder>
 * Prints where it landed: the name, or "name (1).ext" and so on when that's taken.
 * A failed copy leaves nothing behind and exits non-zero with the reason on stderr.
 */
export const DOWNLOAD_SH = [
  'm=$1 src=$2 isdir=$3 dest=$4',
  'piece=4194304',
  'name=$(basename "$src")',
  'mkdir -p "$dest" || exit 1',
  'stem=$name ext=',
  'if [ "$isdir" != 1 ]; then',
  '  case $name in',
  '    ?*.*) stem=${name%.*} ext=.${name##*.} ;;',
  '  esac',
  'fi',
  'target=$dest/$name n=1',
  'while [ -e "$target" ]; do target="$dest/$stem ($n)$ext"; n=$((n+1)); done',
  'tmp=$(mktemp "$dest/.deck-download.XXXXXX") || exit 1',
  'packed=',
  "trap 'rm -f \"$tmp\"; [ -z \"$packed\" ] || hc exec --on \"$m\" -- rm -f \"$packed\" >/dev/null 2>&1' EXIT",
  'there() { hc exec --on "$m" --timeout 600 -- "$@"; }',
  // A folder is packed into one file over there first, so it comes over in pieces like a file.
  'from=$src',
  'if [ "$isdir" = 1 ]; then',
  '  packed=$(there sh -c \'t=$(mktemp) && tar -C "$1" -cf "$t" . && printf "%s\\n" "$t"\' sh "$src") || exit 1',
  '  from=$packed',
  'fi',
  'size=$(there sh -c \'n=$(wc -c < "$1") && echo $n\' sh "$from") || exit 1',
  'i=0',
  'while [ $((i * piece)) -lt "$size" ]; do',
  '  there sh -c \'dd if="$1" bs=$2 skip=$3 count=1 2>/dev/null\' sh "$from" $piece $i >> "$tmp" || exit 1',
  '  i=$((i+1))',
  'done',
  'got=$(wc -c < "$tmp")',
  'if [ "$got" -ne "$size" ]; then echo "Only $got of $size bytes came over." >&2; exit 1; fi',
  'if [ "$isdir" = 1 ]; then',
  '  mkdir "$target" && tar -C "$target" -xf "$tmp" || { rm -rf "$target"; exit 1; }',
  'else',
  '  mv "$tmp" "$target" || exit 1',
  'fi',
  "printf '%s\\n' \"$target\"",
].join('\n')
