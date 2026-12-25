# The always-on server

The Trading Desk also runs on Supabase, every 5 minutes, with the app closed and the phone off.
It runs the same scan and live trader as the pages (`src/desk`); `src/server` replaces only what a
browser provides. Its switches are on the **Live** page under **Always-on server**, for the Admin.

## Keys

Add these in the Supabase dashboard under **Edge Functions → Secrets**. Never put them in this
repository: it is public.

| Name | Value |
| --- | --- |
| `COINBASE_KEY_JSON` | Everything in the JSON file Coinbase gives you. View and Trade permissions, **not** Transfer, and no IP allowlist. Only needed for real trades. |
| `TWELVE_DATA_KEY` | Your Twelve Data key. Without it the server covers crypto only. |

## Real trades

They are off until switched on under **Real trades**. The server then buys only trades the desk
opens from that moment, and other devices leave the buying to it. Before each order it saves a
record and reads the switch again; if either fails, nothing is sent. Three failed orders in a row
switch real trades off. Switching off does not sell: open positions are then yours to manage.

## Changing it

1. `npm run build:server`, then `node --test scripts/desk-server.test.mjs`.
2. Commit and push `supabase/functions/desk-server/bundle.js`.
3. Put that commit's id in `supabase/functions/desk-server/index.ts` and deploy the function
   `desk-server` with JWT checking off (it checks the timer's own password).

The database setup is in `supabase/migrations`.
