# Publish Promethea on Namecheap

1. Back up the existing site. Use cPanel → File Manager and open the domain's document root. The primary domain normally uses public_html. For an additional domain, confirm its document root under Domains.
2. Upload **Promethea-cPanel.zip** and choose Extract in that directory. The ZIP contains index.html, assets, money, the icons and the downloadable local helper directly at the top level. It assumes the website is served at the domain root over HTTPS. No npm build is required on Namecheap.
3. Confirm that index.html is directly in the document root. An existing index.php or redirect may take precedence. Keep a backup before changing anything. Remove the uploaded archive after extraction.
4. Open the HTTPS domain and then /#/desk. Test History → Rebounds and DOGE replay. The app uses hash routes and requires no special Apache rewrite. See [Namecheap's upload guide](https://www.namecheap.com/support/knowledgebase/article/181/27/how-do-i-upload-my-site/).

## Before using real money

This is a static site. Hosting the files does not run the trading engine continuously. The browser must remain open for scans and locally managed exits. Reversal simulations never submit orders. Other live trading features remain available.

If changing domains, browser storage including settings, keys and position records does not migrate. Review existing positions and prevent duplicate trading from the old and new sites. Replacing files on the same domain can retain prior live preferences.

The optional Coinbase helper runs on your own computer. For the new domain, download the updated cors-proxy.js from the Live page and use the displayed command with your exact HTTPS origin, including www only if used. Verify the address before starting it. Do not upload API secrets to the server. Verify sign-in and any configured authentication redirect URLs for the new domain. This package uses the project's existing public Supabase configuration. No Stripe environment overrides were available.

The build was extracted and smoke-tested locally with historical fixtures. The hosting account, production authentication, billing and broker execution were not tested.
