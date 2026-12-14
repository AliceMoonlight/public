# Lunaris Terminal — Aether Bay (web-first)

**Company:** Lunaris Systems  
**Version:** 0.1.1

Rival C.LINK-compatible cartridge host. Runs as a local Node server; the entire cartridge bay and `web` cartridges work in any regular browser. No Electron required for the core experience.

## Run (Ubuntu or anywhere with Node 22+)
```bash
git clone https://github.com/AliceMoonlight/public.git
cd public/lunaris-terminal
node src/portal-server.mjs
```
Open http://127.0.0.1:4778/ in Firefox, Chrome, etc.

The built-in `lunaris-demo` cartridge appears in the bay and launches inside the page.

## What works in the browser today
- Cartridge bay UI
- Launching SHA-pinned `web` runtime cartridges
- Companion chat panel (hooks ready for ChatGPT / Cloudflare)
- Status display and ZIP install field

## What still needs the Node host
- Spawning `web-service` cartridges
- ZIP extraction and filesystem installs
- GitHub relay poller

Electron remains an optional window wrapper. The primary path is the web UI.
