#!/bin/sh
set -eu
cd "$(dirname "$0")"
cargo build --manifest-path src-tauri/Cargo.toml --locked --features custom-protocol "$@"
app="Road HUD.app/Contents"
mkdir -p "$app/MacOS" "$app/Resources"
cp src-tauri/target/debug/road-hud "$app/MacOS/road-hud"
cat > "$app/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>road-hud</string>
<key>CFBundleIdentifier</key><string>studio.road.hud</string>
<key>CFBundleName</key><string>Road HUD</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>0.1.0</string>
<key>CFBundleVersion</key><string>1</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
codesign --force --sign - "Road HUD.app"
