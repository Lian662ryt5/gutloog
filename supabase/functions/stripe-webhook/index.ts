// NEEDS REDEPLOYING: the retry handling below is not live until then.
//
// Stripe retries an event for up to three days, but only when the response
// isn't 2xx. So any failure that could stop a paying customer getting their
// plan must answer 500. Only things no retry could fix answer 200, because an
// endpoint that keeps failing eventually gets disabled for everyone.
//
// Deployed to the "gut log" Supabase project (iftxfnhwdyqzllzmjoca) with
// verify_jwt disabled - Stripe calls this directly (not a signed-in user),
// so it authenticates the request via the Stripe-Signature header instead
// of a JWT, same pattern as send-reminders' CRON_SHARED_SECRET check.
//
// Requires two manually-configured secrets this deploy tool can't set
// itself (Supabase Edge Function secrets are write-only, dashboard-only -
// open this project's Edge Functions -> Secrets to add them):
//   - STRIPE_WEBHOOK_SECRET: the signing secret for the Stripe webhook
//     endpoint that points at this function's URL (Stripe Dashboard ->
//     Developers -> Webhooks -> this endpoint -> Signing secret, starts
//     with "whsec_"). Until it's set, every invocation returns a clean
//     500 "Webhook not configured" rather than processing anything.
//   - STRIPE_SECRET_KEY: this app's checkout buttons are static Stripe
//     Payment Links (js/pricing.js), which never attach custom metadata
//     to the resulting Checkout Session - so `session.metadata.plan` is
//     always empty in practice, and resolvePlanFromPaymentLink() below
//     (which needs this key to call the Stripe API) is the ONLY path
//     that ever resolves which plan was purchased. Despite reading as an
//     optional fallback in the code, this key is required for premium
//     upgrades to work at all, not just a nice-to-have.
//
// Both were confirmed missing/required by a live probe against the
// deployed function (a request with a bogus signature) during a
// production-readiness audit - see that audit's notes for how to verify
// this after adding the secrets.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const supabaseAdmin = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
);

// Payment Link URL -> plan key. Static Stripe Payment Links can't carry
// custom metadata through checkout, so when metadata.plan is missing we
// resolve the plan by looking up which of these links created the session.
const PAYMENT_LINK_PLANS: Record<string, string> = {
  "https://buy.stripe.com/4gMbJ3d8a2ei0tS8Me97G05": "monthly",
  "https://buy.stripe.com/00w4gBece8CGb8wbYq97G04": "annual",
  "https://buy.stripe.com/5kQbJ35FI3imfoMgeG97G02": "lifetime",
};

// Throws if the plan can't be worked out, so that Stripe retries.
async function resolvePlanFromPaymentLink(paymentLinkId: string): Promise<string> {
  const secretKey = Deno.env.get("STRIPE_SECRET_KEY");
  if (!secretKey) throw new Error("STRIPE_SECRET_KEY not configured");
  const res = await fetch(`https://api.stripe.com/v1/payment_links/${paymentLinkId}`, {
    headers: { "Authorization": `Bearer ${secretKey}` },
  });
  if (!res.ok) throw new Error(`payment link lookup failed: HTTP ${res.status}`);
  const link = await res.json();
  const plan = PAYMENT_LINK_PLANS[link.url];
  if (!plan) throw new Error(`payment link ${link.url} is not in PAYMENT_LINK_PLANS`);
  return plan;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// supabase-js returns errors rather than throwing them.
function throwIfError({ error }: { error: { message: string } | null }) {
  if (error) throw error;
}

// deno-lint-ignore no-explicit-any
async function handleCheckoutCompleted(session: any) {
  // The app puts the user's id on every checkout it opens, so without one (or
  // without a plan or payment link) there is no account to upgrade, and a
  // retry wouldn't change that. Someone may still have paid: look them up in
  // Stripe by this session id.
  const userId = session.metadata?.user_id || session.client_reference_id;
  if (!UUID.test(userId || "") || !(session.metadata?.plan || session.payment_link)) {
    console.error("PAID BUT NOT MATCHED TO AN ACCOUNT", { userId, sessionId: session.id });
    return;
  }
  const plan = session.metadata?.plan || await resolvePlanFromPaymentLink(session.payment_link);

  // Lifetime is never replaced: ending the subscription that replaced it
  // would drop the customer to free. This also covers an older purchase's
  // retry arriving after they bought Lifetime.
  const current = await supabaseAdmin.from("profiles").select("tier").eq("id", userId).maybeSingle();
  throwIfError(current);
  if (current.data?.tier === "lifetime" && plan !== "lifetime") {
    console.error("Lifetime member also bought a subscription - consider refunding it", { plan, sessionId: session.id });
    return;
  }

  const { error } = await supabaseAdmin.from("profiles").upsert({
    id: userId,
    tier: plan,
    stripe_customer_id: session.customer,
    stripe_subscription_id: session.subscription || null,
  });
  if (error?.code === "23503") { // the account has been deleted since checkout
    console.error("PAID BUT THE ACCOUNT NO LONGER EXISTS", { userId, sessionId: session.id });
    return;
  }
  if (error) throw error;
}

async function setTierForSubscription(subscriptionId: string, tier: string) {
  throwIfError(await supabaseAdmin.from("profiles").update({ tier }).eq("stripe_subscription_id", subscriptionId));
}

async function verifyStripeSignature(payload: string, sigHeader: string, secret: string): Promise<boolean> {
  const parts = sigHeader.split(",").map((p) => p.split("="));
  const timestamp = parts.find(([k]) => k === "t")?.[1];
  // While the signing secret is being changed, Stripe sends one v1 per secret.
  const signatures = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!timestamp || !signatures.length) return false;
  const signedPayload = `${timestamp}.${payload}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signedPayload));
  const expected = Array.from(new Uint8Array(sigBuf)).map((b) => b.toString(16).padStart(2, "0")).join("");
  return signatures.includes(expected);
}

Deno.serve(async (req: Request) => {
  const payload = await req.text();
  const sig = req.headers.get("Stripe-Signature") || "";
  const secret = Deno.env.get("STRIPE_WEBHOOK_SECRET") || "";

  if (!secret) {
    console.error("STRIPE_WEBHOOK_SECRET not configured");
    return new Response("Webhook not configured", { status: 500 });
  }

  const valid = await verifyStripeSignature(payload, sig, secret);
  if (!valid) {
    return new Response("Invalid signature", { status: 400 });
  }

  let event;
  try {
    event = JSON.parse(payload);
  } catch {
    return new Response("Invalid payload", { status: 400 });
  }

  try {
    const object = event.data.object;
    if (event.type === "checkout.session.completed") {
      await handleCheckoutCompleted(object);
    } else if (event.type === "customer.subscription.deleted") {
      await setTierForSubscription(object.id, "free");
    } else if (event.type === "customer.subscription.updated") {
      if (object.status === "canceled" || object.status === "unpaid") {
        await setTierForSubscription(object.id, "free");
      } else if (object.status === "active" && event.data.previous_attributes?.status === "unpaid") {
        // They paid the overdue invoice: undo the downgrade above.
        const yearly = object.items?.data?.[0]?.price?.recurring?.interval === "year";
        await setTierForSubscription(object.id, yearly ? "annual" : "monthly");
      }
    }
  } catch (e) {
    console.error("webhook handling failed, asking Stripe to retry", { eventId: event.id, type: event.type }, e);
    return new Response("Temporary failure, please retry", { status: 500 });
  }

  return new Response(JSON.stringify({ received: true }), {
    headers: { "Content-Type": "application/json" },
  });
});
