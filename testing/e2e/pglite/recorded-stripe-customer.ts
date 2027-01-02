import capture from "../../../server/src/features/entitlements/testing/captures/webhook-payment-intent-succeeded-saved-card-already-processed.json";

const [charge] = JSON.parse(capture.request.body).data.object.charges.data;
const { brand, last4 } = charge.payment_method_details.card;

/** A test-mode customer with a saved card, from a recorded payment with it. */
export const RECORDED_STRIPE_CUSTOMER: {
  id: string;
  card: { brand: string; last4: string };
  paymentMethodId: string;
} = {
  id: charge.customer,
  card: { brand, last4 },
  paymentMethodId: charge.payment_method,
};
