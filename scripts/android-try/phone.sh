#!/usr/bin/env bash
# The player, then the phone's own ways: one after the other whatever comes of them.
failed=0
node scripts/android-try/drive.mjs apk/aurora-x86_64.apk songs out || failed=1
node scripts/android-try/phone.mjs songs out/phone apk/aurora-x86_64.apk || failed=1
exit $failed
