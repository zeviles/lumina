# Lumina relay

Lumina's own sync relay for device sync and watch parties: a small MQTT-over-WebSocket broker that runs on
Cloudflare Workers' free plan. Everything Lumina sends through it is already end-to-end encrypted, and nothing is stored.

## Put it online (once)

1. Make a free Cloudflare account at https://dash.cloudflare.com/sign-up.
2. In this folder run:
   ```
   npx wrangler login
   npx wrangler deploy
   ```
3. Wrangler prints the address, like `https://lumina-relay.<your-name>.workers.dev`.
4. In Lumina: Settings → Sync with another device → Own relay, enter `wss://lumina-relay.<your-name>.workers.dev`
   on every device (or have it built into the next release as the default).

The public relays stay in use alongside it, so sync still works if this one is ever down.
