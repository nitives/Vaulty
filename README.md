<div align="center">
    <br/>
    <p>
        <img src="resources/icons/png/icon-rounded.png"
            title="Vaulty" alt="Vaulty logo" width="120" />
        <h1>Vaulty</h1>
    </p>
    <p width="120">
        Your local-first scrapbook for screenshots, notes, and links.
    </p>
    <br/>
</div>

## Downloads

> [!NOTE]
> Vaulty is currently only avalible for Windows.

- [Download](https://github.com/nitives/Vaulty/releases/latest)

## Features

- **Local-first**: All your data is stored locally on your device.
- **Easy to use**: Simply paste or drag and drop content to create a new item.
- **Tag-based organization**: Keep your items organized with tags.
- **Search**: Find your items quickly with powerful search `Ctrl+F`.
- **Customizable**: Customize the look and feel of the app.

## Building and checking

Use Node.js 20.19+ and `npm ci`. Run `npm run build:all`,
`npm run lint --workspace apps/web`, and `npm test` before packaging.
`npm run check:billing` additionally requires Deno 2 and checks the Edge Functions
with mocked Stripe/Supabase regression tests; it does not charge a card.
`npm run test:desktop-server` checks that the packaged web bundle starts through
Electron as a background utility, serves the app, and shuts down cleanly.

The app bundles the public Supabase URL and publishable key from
`apps/web/public-config.json`. These are intentionally public client credentials;
Row Level Security and signed-in user tokens protect account data. Override both
with `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` in
`apps/web/.env.local` when targeting a different project. Invalid values fail the
build. Never put Stripe secrets, Supabase secret keys, or service-role keys there.

Next.js embeds these values at build time. An already-installed unconfigured
release must be replaced with a rebuilt installer; adding environment variables
after installation cannot repair its JavaScript bundle.

## Billing deployment

Deploy `create-checkout-session`, `customer-portal`, and `stripe-webhook` from
`supabase/functions` to the same project as the app's public configuration.
Configure server-only secrets in Supabase:

- `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`.
- `STRIPE_SYNC_MONTHLY_PRICE_ID`, `STRIPE_SYNC_YEARLY_PRICE_ID`, and
  `STRIPE_SUPPORTER_PRICE_ID` (use prices from the same Stripe mode/account).
- `APP_URL`, an HTTP(S) return page for Checkout and the billing portal.

The database must have the tables and RLS policies in `supabase/vaulty_sync.sql`.
Enable Stripe's customer portal. Send these events to
`https://<project-ref>.supabase.co/functions/v1/stripe-webhook`:
`checkout.session.completed`, `checkout.session.async_payment_succeeded`,
`customer.subscription.updated`, and `customer.subscription.deleted`.
The webhook disables gateway JWT verification in `supabase/config.toml` and
verifies Stripe signatures itself. Checkout and portal validate the user session.

Before releasing backend changes, use a Stripe test-mode project and signed-in
test account to complete Checkout, verify the entitlement, renew/cancel a
subscription, and open the portal. Local mocked tests cannot verify deployed
Stripe settings or a real completed payment.
