import Stripe from "npm:stripe@22.6.2";
import { parseBillingPlan } from "./_shared/billing.ts";

type Handler = (req: Request) => Promise<Response>;
const handlers: Handler[] = [];
const serve = Deno.serve;
Deno.serve = ((handler: Handler) => {
  handlers.push(handler);
  return {};
}) as typeof Deno.serve;
try {
  await import("./create-checkout-session/index.ts");
  await import("./customer-portal/index.ts");
  await import("./stripe-webhook/index.ts");
} finally {
  Deno.serve = serve;
}
const [checkout, portal, webhook] = handlers;

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
const request = (body: unknown) =>
  new Request("https://functions.test", {
    method: "POST",
    headers: { Authorization: "Bearer test-user" },
    body: JSON.stringify(body),
  });

async function withBackend(
  run: (writes: Record<string, unknown>[]) => Promise<void>,
  failPortal = false,
  paymentStatus = "paid",
) {
  const env = {
    SUPABASE_URL: "https://database.test",
    SUPABASE_ANON_KEY: "test-public",
    SUPABASE_SERVICE_ROLE_KEY: "test-server",
    STRIPE_SECRET_KEY: "sk_test_example",
    STRIPE_WEBHOOK_SECRET: "whsec_test",
    STRIPE_SYNC_MONTHLY_PRICE_ID: "price_monthly",
    APP_URL: "https://vaulty.test",
  };
  const previous = Object.fromEntries(
    Object.keys(env).map((key) => [key, Deno.env.get(key)]),
  );
  for (const [key, value] of Object.entries(env)) Deno.env.set(key, value);
  const fetch = globalThis.fetch;
  const writes: Record<string, unknown>[] = [];
  globalThis.fetch = async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    if (url.pathname === "/auth/v1/user") {
      return json({ id: "user_1", email: "test@example.com" });
    }
    if (url.pathname.startsWith("/rest/v1/")) {
      if (req.method === "POST") {
        writes.push(await req.json());
        return json({});
      }
      return json({ provider_customer_id: "cus_test" });
    }
    if (url.pathname === "/v1/prices/price_monthly") {
      return json({ id: "price_monthly", type: "recurring" });
    }
    if (url.pathname === "/v1/checkout/sessions" && req.method === "POST") {
      return json({ url: "https://checkout.stripe.com/test" });
    }
    if (url.pathname === "/v1/billing_portal/sessions") {
      return failPortal
        ? json(
            {
              error: {
                message: "Portal unavailable",
                type: "invalid_request_error",
              },
            },
            400,
          )
        : json({ url: "https://billing.stripe.com/test" });
    }
    if (url.pathname === "/v1/checkout/sessions/cs_test") {
      return json({
        id: "cs_test",
        client_reference_id: "user_1",
        customer: "cus_test",
        payment_status: paymentStatus,
        metadata: { plan: "supporter" },
      });
    }
    if (url.pathname === "/v1/checkout/sessions/cs_test/line_items") {
      return json({ data: [{ price: { id: "price_supporter" } }] });
    }
    if (url.pathname === "/v1/subscriptions/sub_test") {
      return json({
        id: "sub_test",
        customer: "cus_test",
        status: "active",
        metadata: { plan: "sync_monthly", supabase_user_id: "user_1" },
        items: {
          data: [
            {
              price: { id: "price_monthly" },
              current_period_end: 2000000000,
            },
          ],
        },
      });
    }
    throw new Error(`Unexpected backend request: ${req.method} ${req.url}`);
  };
  try {
    await run(writes);
  } finally {
    globalThis.fetch = fetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
  }
}

Deno.test(
  "checkout rejects malformed and unknown plans instead of charging monthly",
  async () => {
    assert(
      parseBillingPlan({ plan: "sync_yearly" }) === "sync_yearly",
      "valid plan rejected",
    );
    for (const body of [null, {}, { plan: "typo" }, { plan: 1 }]) {
      const response = await checkout(request(body));
      assert(response.status === 400, "invalid plan accepted");
    }
  },
);

Deno.test(
  "checkout and portal return Stripe URLs for an authenticated user",
  () =>
    withBackend(async () => {
      for (const [handler, body] of [
        [checkout, { plan: "sync_monthly" }],
        [portal, {}],
      ] as const) {
        const response = await handler(request(body));
        assert(response.status === 200, await response.clone().text());
        assert(
          (await response.json()).url.startsWith("https://"),
          "Missing Stripe URL",
        );
      }
    }),
);

Deno.test("portal failures return readable JSON with CORS headers", () =>
  withBackend(async () => {
    const response = await portal(request({}));
    assert(response.status === 502, "Unexpected status");
    assert(
      response.headers.get("Access-Control-Allow-Origin") === "*",
      "Missing CORS",
    );
    assert(
      (await response.json()).error.includes("Portal unavailable"),
      "Missing error",
    );
  }, true),
);

async function signedEvent(type: string, id: string) {
  const stripe = new Stripe("sk_test_example");
  const payload = JSON.stringify({
    id: "evt_test",
    type,
    data: { object: { id } },
  });
  const signature = await stripe.webhooks.generateTestHeaderStringAsync({
    payload,
    secret: "whsec_test",
    cryptoProvider: Stripe.createSubtleCryptoProvider(),
  });
  return new Request("https://functions.test", {
    method: "POST",
    headers: { "stripe-signature": signature },
    body: payload,
  });
}

Deno.test("delayed successful payments grant supporter access", () =>
  withBackend(async (writes) => {
    const response = await webhook(
      await signedEvent("checkout.session.async_payment_succeeded", "cs_test"),
    );
    assert(response.status === 200, await response.clone().text());
    assert(
      writes.length === 1 && writes[0].status === "active",
      "Payment not fulfilled",
    );
    assert(writes[0].user_id === "user_1", "Wrong entitlement owner");
  }),
);

Deno.test(
  "subscription expiry uses current Stripe subscription-item period",
  () =>
    withBackend(async (writes) => {
      const response = await webhook(
        await signedEvent("customer.subscription.updated", "sub_test"),
      );
      assert(response.status === 200, await response.clone().text());
      assert(
        writes[0]?.active_until === new Date(2000000000 * 1000).toISOString(),
        "Missing expiry",
      );
    }),
);

Deno.test("unsigned webhooks never write entitlements", () =>
  withBackend(async (writes) => {
    const response = await webhook(request({}));
    assert(
      response.status === 400 && writes.length === 0,
      "Unsigned event accepted",
    );
  }),
);

Deno.test("unpaid checkout does not grant access", () =>
  withBackend(
    async (writes) => {
      const response = await webhook(
        await signedEvent("checkout.session.completed", "cs_test"),
      );
      assert(
        response.status === 200 && writes.length === 0,
        "Unpaid checkout fulfilled",
      );
    },
    false,
    "unpaid",
  ),
);

Deno.test(
  "fully discounted checkout grants access without requiring a charge",
  () =>
    withBackend(
      async (writes) => {
        const response = await webhook(
          await signedEvent("checkout.session.completed", "cs_test"),
        );
        assert(
          response.status === 200 && writes[0]?.status === "active",
          "Free checkout not fulfilled",
        );
      },
      false,
      "no_payment_required",
    ),
);

Deno.test("checkout and portal require authorization", () =>
  withBackend(async () => {
    for (const handler of [checkout, portal]) {
      const response = await handler(
        new Request("https://functions.test", {
          method: "POST",
          body: JSON.stringify({ plan: "sync_monthly" }),
        }),
      );
      assert(response.status === 401, "Unsigned billing request accepted");
    }
  }),
);
