// The always-on Trading Desk (docs/SERVER.md). It checks the timer's own password, so JWT checking is off.
// The commit id pins exactly which build runs.
// @ts-ignore: plain JavaScript bundle
import { handle } from "https://raw.githubusercontent.com/kadokalein/Website/31f9aec174559594eed4718e77e88d5c3ba0d14c/supabase/functions/desk-server/bundle.js";

Deno.serve(handle);
