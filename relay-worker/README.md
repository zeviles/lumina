# Lumina relay

Lumina's own sync relay for device sync and watch parties: a small MQTT-over-WebSocket broker that runs on
Cloudflare Workers' free plan. Everything Lumina sends through it is already end-to-end encrypted. It keeps only
each device's latest encrypted copy (so a device that was off can catch up), for 30 days; everything else is passed on and gone.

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

Already running an older version? Run `npx wrangler deploy` again: copies for offline devices need this one.

**For everyone at once, without a new app version:** put its `wss://…workers.dev` address first in `relays.json` on
GitHub (`main`). Every copy of Lumina reads that list within an hour. The free plan stops at 100,000 requests a day,
which is a few hundred linked people; for a big launch switch the Worker to the Workers Paid plan first. Every group of
linked devices has its own hub, so there is no limit on how many groups there are.

The public relays stay in use alongside it, so sync still works if this one is ever down.
