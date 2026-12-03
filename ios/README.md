# Atelier for iPhone

A remote for Atelier: generate images and video, browse the gallery (save to Photos, share, reuse settings, delete) and watch the monitor, from an iPhone on the same Wi-Fi as the Mac. SwiftUI, iOS 18+, iPhone and iPad; tabs turn into a sidebar on wide screens (the iPhone Duo's inner screen, iPad). Face swap stays on the Mac.

## On the Mac

Atelier → Settings → Network → **Share on local network**, then **Restart now**. Optionally set an **Access key**. Each running Atelier announces itself on the Wi-Fi (Bonjour `_atelier._tcp`) with its own port (the first free one from 7860). If a firewall such as Little Snitch asks, allow incoming connections for Atelier.

## Build and run

```bash
brew install xcodegen          # once
cd ios && xcodegen             # writes AtelierRemote.xcodeproj from project.yml
open AtelierRemote.xcodeproj
```

In Xcode pick your iPhone, set your team under Signing & Capabilities, and Run. The app lists every Atelier it finds under **Servers**; tap one (enter the access key if it has one) or type an address such as `http://my-mac.local:7860`.

## Files

| File | What it does |
|---|---|
| `AtelierRemote/Atelier.swift` | API client (same REST API as the Mac app, docs/API.md), data types, access key in the Keychain |
| `AtelierRemote/ServersScreen.swift` | Bonjour discovery and connecting |
| `AtelierRemote/GenerateScreens.swift` | Image and Video screens, job progress |
| `AtelierRemote/GalleryScreen.swift` | Gallery, result detail, save, share, delete |
| `AtelierRemote/MonitorScreen.swift` | GPU, memory, CPU, running job, loaded models |
| `AtelierRemote/AtelierRemoteApp.swift` | App, tabs, forms, Reuse |
| `project.yml` | XcodeGen project: Info.plist keys for local network, Bonjour and Photos |
