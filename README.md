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

Use Node.js 22.12+ (Node.js 24 recommended) and `npm ci`. Run `npm run build:all`,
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

## Sidebar ordering

Pages and folders share a saved sidebar order. Drag to the insertion line to put
a page before, between, or below folders. Drop onto a folder's row to move a page
inside it; drag back to a root insertion line to move it out again.

## Tabs

Use the titlebar's **+** button to open a tab. Each tab keeps its view, search,
tag filter, scroll position, and input draft. Tabs share the same library and
background indexing. The tab list and navigation restore on refresh within the
same window; unsaved drafts and attachments stay in memory only.

- **Ctrl+Tab / Ctrl+Shift+Tab:** switch immediately to the next/previous tab
  in titlebar order, wrapping at either end.
- **Ctrl+T / Cmd+T:** open a new tab.
- **Ctrl+W / Cmd+W:** close the current tab. Closing the last tab opens a fresh
  tab and keeps Vaulty running.
- Click a tab to select it; use its close button or middle-click to close it.
  Focused tabs also support Left/Right, Home/End, and Delete.

## Boards

Open **Boards** above the sidebar to browse saved items in a **Masonry** layout.
Text notes have their own cards with editable checklists; images, links, and other
media use their existing containers.
Use **Add sources** to include the entire library or specific pages and folders.
Selected folders include pages in all nested folders and follow future page
additions and moves. Right-click any sidebar page or folder and choose
**Add to Boards** to include it directly. Removing a source only changes the board.
Sources are saved on this device. Search, tags, editing, moving,
and deleting items work with the same library as Home.

## Desktop updates

Vaulty uses Electron 44's native macOS window controls and follows the installed
system's appearance, including the updated window controls on macOS 26 and later.
There is no custom Liquid Glass backdrop. The existing transparency options and
tint sliders remain available. This runtime requires macOS 13 or later.

Installed Windows builds check published GitHub releases at startup, every four
hours, after waking from sleep, and when connectivity returns. Updates download in
the background. Once ready, **Update Available** appears in the titlebar; clicking
it runs the NSIS update silently and restarts Vaulty. Closing to the tray does not
block installation. The updater stops Vaulty's background server on shutdown and
does not terminate unrelated Node processes.

macOS builds remain unsigned and do not need an Apple Developer account. They
check for new versions and show the same **Update Available** button, which opens
the matching architecture's DMG download. The user installs it manually; the app
does not quit or attempt an unsupported automatic replacement. Settings → About
provides manual checks, download progress on Windows, and recovery links.

Updates are disabled in development. Release tags must match both package
versions and their lockfile entries. The release workflow verifies manifest
versions, referenced artifacts, sizes, checksums, and both macOS architecture ZIPs
before creating the draft release. Publish that draft to make the update visible
to installed apps; draft releases are not an update feed.

Before releasing updater changes, test an installed older Windows version against
a newer published test release, including close-to-tray, restart, and an interrupted
download. Mocked regression tests cannot exercise a real NSIS replacement. On
macOS, verify that the correct DMG opens and the existing vault survives manual
replacement.

## Local image search

Images are indexed in a background worker using quantized CLIP ViT-B/32. Search
combines visual similarity with OCR, captions, and tags; exact text matches rank
first. Grouped images match their most relevant member. Date, size, page, and tag
filters apply to both visual and text results.

Visual search and English OCR are enabled by default and can be disabled
separately in Settings → Behavior → Image Processing. The first use downloads
about 155 MB of CLIP weights plus OCR language data. Inference runs on the device;
images and queries are not sent to an AI service. Executable OCR and ONNX runtimes
are copied from installed dependencies into the web bundle by `predev`/`prebuild`.
Embeddings and recognized text are cached in IndexedDB on each device, independently
of synced item records. Existing images are indexed automatically; removed images
are pruned from the index. Clearing browser storage rebuilds the index.

Indexing processes one image at a time, reuses the OCR worker, and caps OCR's longest
image edge at 2400 pixels. CLIP uses one CPU thread for compatibility without WebGPU.
Search queries are debounced and take priority over the next image in the queue;
workers are released after a minute of inactivity. Search shows indexing progress
and a retry action when files or first-use downloads are unavailable. The visual
similarity cutoff is a starting heuristic (0.22), not a calibrated confidence score;
validate it against representative libraries before changing models or thresholds.
OCR currently recognizes English and may miss small or stylized text.

Run `npm run test:image-search-protocol` to verify local image fetches in a real
Electron renderer and worker, including CORS and missing-file responses. The test
uses a temporary vault and requires a graphical desktop session. Restart the
desktop app after changing protocol registration; a web-page reload is not enough.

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
