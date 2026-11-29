#!/usr/bin/env bash
# Checks a built Spatia APK before it is published:
#   check-apk.sh <apk> <origin> <release|debug>
# - the launch, manage-space and link-filter addresses all point at <origin> (https://host[:port]);
#   a portless origin must have a portless link filter, because Android matches links by port, and
#   only LinkActivity (which checks the origin) may filter links
# - exactly one signing certificate. release: its SHA-256 is listed for this package in assetlinks.json.
#   debug: it is the Android debug certificate, never a key assetlinks.json trusts
# Any failure, including apksigner or aapt2 failing, exits non-zero.
set -euo pipefail

apk=$1
origin=$2
signing=$3
package=com.teammeshworks.spatia
here=$(cd "$(dirname "$0")" && pwd)
assetlinks=$here/../web/editor/public/.well-known/assetlinks.json

fail() {
  echo "::error::$(basename "$apk"): $*" >&2
  exit 1
}

[[ $origin =~ ^https://([a-z0-9.-]+)(:([0-9]+))?$ ]] || fail "origin '$origin' is not https://host[:port]"
host=${BASH_REMATCH[1]}
port=${BASH_REMATCH[3]}
[[ $port != 443 ]] || fail "write the production origin without :443"
[[ $signing == release || $signing == debug ]] || fail "signing must be release or debug, not '$signing'"

build_tools=$(find -L "$ANDROID_HOME/build-tools" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -1)
[[ -n $build_tools ]] || fail "no Android build-tools under $ANDROID_HOME"

# --- Addresses -------------------------------------------------------------------------------
manifest=$("$build_tools/aapt2" dump xmltree --file AndroidManifest.xml "$apk") ||
  fail "aapt2 could not read the manifest"
# Prints meta-data values as "meta <name> <value>" and link-filter data inside activities (not
# <queries>) as "host <activity> <value>" / "port <activity> <value>"
facts=$(awk '
  function value(line) { sub(/^[^"]*"/, "", line); sub(/".*$/, "", line); return line }
  /^ *E: / { element = $2; if (element == "activity" || element == "queries") { scope = element; activity = "" } }
  element == "activity" && activity == "" && /android:name\(/ { activity = value($0) }
  element == "meta-data" && /android:name\(/ { meta = value($0); next }
  element == "meta-data" && /android:value\(/ && meta != "" { print "meta", meta, value($0); meta = "" }
  scope == "activity" && element == "data" && /android:host\(/ { print "host", activity, value($0) }
  scope == "activity" && element == "data" && /android:port\(/ { print "port", activity, value($0) }
' <<<"$manifest")

meta() { awk -v name="android.support.customtabs.trusted.$1" '$1 == "meta" && $2 == name { print $3 }' <<<"$facts"; }
[[ $(meta DEFAULT_URL) == "$origin/" ]] || fail "launches '$(meta DEFAULT_URL)', expected '$origin/'"
[[ $(meta MANAGE_SPACE_URL) == "$origin/" ]] || fail "manages '$(meta MANAGE_SPACE_URL)', expected '$origin/'"
# Only LinkActivity may filter links: it checks the origin, while LauncherActivity trusts any https
# link its own filters match, which for a portless filter includes other ports
link_activity=$package.LinkActivity
links=$(awk '$1 == "host" || $1 == "port"' <<<"$facts")
[[ $(awk '{ print $2 }' <<<"$links" | sort -u) == "$link_activity" ]] ||
  fail "links must be filtered only by $link_activity, found: $(tr '\n' ' ' <<<"$links")"
[[ $(awk '$1 == "host" { print $3 }' <<<"$links") == "$host" ]] ||
  fail "the link filter does not declare exactly the host $host"
[[ $(awk '$1 == "port" { print $3 }' <<<"$links") == "$port" ]] ||
  fail "the link filter port is '$(awk '$1 == "port" { print $3 }' <<<"$links")', expected '${port:-none}'"

resources=$("$build_tools/aapt2" dump resources "$apk") || fail "aapt2 could not read the resources"
grep -A1 'string/asset_statements$' <<<"$resources" | grep -qF "\"site\": \"$origin\"}" || fail "asset_statements does not name $origin"

# --- Signer ----------------------------------------------------------------------------------
certs=$("$build_tools/apksigner" verify --print-certs "$apk") || fail "apksigner could not verify the signature"
# apksigner prints "Signer #1 certificate …" (build-tools 36) or "V2 Signer: certificate …" with a
# line set per signature scheme (37+). Either way the APK must name exactly one certificate
field() { sed -En "s/^(Signer #[0-9]+|V[0-9.]+ Signer:) certificate $1: //p" <<<"$certs" | sort -u; }
printed() { echo "$(basename "$build_tools") apksigner printed: $(tr '\n' ' ' <<<"$certs")"; }
digests=$(field SHA-256\ digest)
[[ -n $digests && $(wc -l <<<"$digests") == 1 ]] || fail "expected exactly one signing certificate; $(printed)"
[[ $digests =~ ^[0-9a-f]{64}$ ]] || fail "no complete SHA-256 digest; $(printed)"
fingerprint=$(tr 'a-f' 'A-F' <<<"$digests" | sed 's/../&:/g; s/:$//')

trusted=$(jq -r --arg package "$package" '
  .[] | select(.target.namespace == "android_app" and .target.package_name == $package)
      | .target.sha256_cert_fingerprints[]' "$assetlinks") || fail "jq could not read $assetlinks"
listed=false
grep -qxF "$fingerprint" <<<"$trusted" && listed=true

if [[ $signing == release ]]; then
  $listed || fail "signed with $fingerprint, which assetlinks.json does not list for $package"
else
  [[ $(field DN) == *CN=Android\ Debug ]] || fail "not signed with the debug certificate; $(printed)"
  ! $listed || fail "a debug build is signed with a key assetlinks.json trusts"
fi

echo "$(basename "$apk"): opens $origin/ (link port ${port:-none}), $signing-signed with $fingerprint"
