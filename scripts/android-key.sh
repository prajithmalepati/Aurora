#!/usr/bin/env bash
# Makes the key the phone app is signed with: aurora-android.p12 and, beside it, its password.
#
#   bash scripts/android-key.sh <folder>
#
# Android installs a newer Aurora over an older one only if the same key signed both. So it is made once, and both files
# are kept safe outside the repository: whoever loses them can never update the app on anybody's phone again.
# The release takes them from two secrets of the repository, ANDROID_KEYSTORE and ANDROID_KEY_PASSWORD:
#
#   base64 -w0 aurora-android.p12 | gh secret set ANDROID_KEYSTORE
#   gh secret set ANDROID_KEY_PASSWORD < aurora-android-password.txt
set -euo pipefail
# Git Bash on Windows would take /CN=Aurora for a path
export MSYS_NO_PATHCONV=1

mkdir -p "${1:?which folder?}"
cd "$1"
if [ -e aurora-android.p12 ] || [ -e aurora-android-password.txt ]; then
  echo "There is a key in $PWD already, and it stays." >&2
  exit 1
fi
umask 077
trap 'rm -f key.pem certificate.pem' EXIT
openssl rand -hex 24 | tr -d '\r\n' > aurora-android-password.txt
openssl req -x509 -newkey rsa:4096 -sha256 -days 10950 -nodes -subj /CN=Aurora -keyout key.pem -out certificate.pem 2> /dev/null
openssl pkcs12 -export -name aurora -inkey key.pem -in certificate.pem -out aurora-android.p12 -passout file:aurora-android-password.txt
echo "The key and its password are in $PWD"
openssl x509 -in certificate.pem -noout -fingerprint -sha256
