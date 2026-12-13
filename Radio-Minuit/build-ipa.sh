#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"

SDK=${SDKROOT:-}
CLANG=${IOS_CLANG:-}
LDID=${IOS_LDID:-ldid}
if [[ -z "$SDK" ]]; then SDK=$(xcrun --sdk iphoneos --show-sdk-path); fi
if [[ -z "$CLANG" ]]; then CLANG=$(xcrun --sdk iphoneos --find clang); fi
command -v "$LDID" >/dev/null || { echo "ldid est requis." >&2; exit 1; }
[[ -f "$SDK/System/Library/Frameworks/UIKit.framework/Headers/UIKit.h" ]] || {
  echo "SDK iPhoneOS introuvable ou incomplet." >&2; exit 1;
}

LINKER=()
if [[ -n "${IOS_LD:-}" ]]; then LINKER+=("-fuse-ld=$IOS_LD"); fi
if [[ -n "${IOS_LINKER_VERSION:-}" ]]; then LINKER+=("-mlinker-version=$IOS_LINKER_VERSION"); fi

OUT="$PWD/build"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
APP="$TMP/Payload/RadioMinuit.app"
mkdir -p "$APP" "$OUT"
cp ios/Info.plist ios/Icon*.png "$APP/"
cp ios/SocketRocket/LICENSE "$APP/SocketRocket-LICENSE.txt"
cp -R web "$APP/web"

TARGET=(-target armv7-apple-ios6.0 -isysroot "$SDK")
OBJECTS=()
for source in ios/main.m ios/RadioAudio.m ios/SocketRocket/SRWebSocket.m; do
  object="$TMP/$(basename "$source" .m).o"
  "$CLANG" "${TARGET[@]}" -fobjc-arc -Werror=unguarded-availability -c "$source" -o "$object"
  OBJECTS+=("$object")
done

# The object files use the ARC runtime already in iOS 6. Linking them
# separately avoids Clang's optional libarclite dependency.
"$CLANG" "${TARGET[@]}" "${LINKER[@]}" "${OBJECTS[@]}" -lobjc -licucore \
  -framework UIKit -framework Foundation -framework CoreFoundation -framework CFNetwork \
  -framework Security -framework AVFoundation -framework AudioToolbox -o "$APP/RadioMinuit"
file "$APP/RadioMinuit" | grep -qi 'Mach-O armv7 executable' || {
  echo "Le binaire produit n’est pas un exécutable Mach-O ARMv7." >&2; exit 1;
}

# iOS 6 requires a SHA-1 CodeDirectory.
"$LDID" -S -Hsha1 "$APP"
archive="$TMP/RadioMinuit.ipa"
(cd "$TMP" && zip -rq "$archive" Payload)
unzip -tq "$archive"
mv -f "$archive" "$OUT/RadioMinuit.ipa"
echo "$OUT/RadioMinuit.ipa"
