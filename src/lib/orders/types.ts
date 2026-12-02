export type OrderStatus =
  | "pending"
  | "confirmed"
  | "processing"
  | "in_transit"
  | "delivered"
  | "partial_delivered"
  | "refuse_return"
  | "cancelled";

export type OrderSource = "website" | "facebook" | "instagram" | "shop" | "pos" | "api";

export interface OrderUtm {
  source?: string;
  medium?: string;
  campaign?: string;
  adSet?: string;
  ad?: string;
}

export type RefusalReason =
  | "wrong_size"
  | "defect"
  | "not_as_shown"
  | "customer_refused"
  | "unreachable"
  | "fake_order"
  | "delayed_delivery"
  | "other"
  | (string & {});

export type KnownCancelReason =
  | "customer_changed_mind"
  | "wrong_order"
  | "duplicate_order"
  | "customer_requested_cancellation"
  | "unable_to_contact"
  | "other";

/** Older orders store a key from the list above; newer ones store the reason text chosen in Settings → Orders. */
export type CancelReason = KnownCancelReason | (string & {});

export type SettlementStatus = "settled" | "pending";

export interface OrderItem {
  id: string;
  productId: string;
  productName: string;
  productEmoji?: string;
  variantId: string;
  color: string;
  size: string;
  sku: string;
  price: number;
  qty: number;
  /** Currency amount knocked off this line's total. */
  discount: number;
}

export interface CourierInfo {
  company: string;
  trackingId: string;
  dispatchDate?: string;
  forwardCost: number;
  returnCost: number;
  otherCost: number;
  codFee?: number;
  /** Raw status Steadfast last reported for this consignment (e.g. "in_review", "partial_delivered"). */
  status?: string;
}

export interface DeliveryResult {
  customerPaid: number;
  /** Quantities the customer kept on a partial delivery, keyed by order line id. */
  itemsKept?: { itemId: string; qty: number }[];
  deliveryDate?: string;
  settlementStatus?: SettlementStatus;
}

export interface ReturnInfo {
  returnRequired: boolean;
  returnReceived: boolean;
  returnDate?: string;
}

export interface CancellationInfo {
  cancelledAt?: string;
  cancelledBy?: string;
  reason?: CancelReason;
  refusalReason?: RefusalReason;
  notes?: string;
}

export interface ActivityEntry {
  id: string;
  at: string;
  label: string;
  detail?: string;
  /** Who performed the action (from the signed-in user at the time). Older entries don't have it. */
  by?: string;
}

export interface OrderExchange {
  id: string;
  at: string;
  returned: { itemId: string; qty: number; unitValue: number }[];
  given: OrderItem[];
  returnedValue: number;
  givenValue: number;
  /** Positive means customer paid; negative means money refunded. */
  cashDifference: number;
  by: string;
}

export interface Order {
  id: string;
  orderNumber: string;
  status: OrderStatus;

  // Section A — customer information
  customerName: string;
  phone: string;
  altPhone?: string;
  address: string;
  district?: string;
  area?: string;
  notes?: string;

  // Section B — products
  items: OrderItem[];

  // Section C — amounts
  deliveryCharge: number;

  /** Set when the order was created from the POS (delivery sale). */
  source?: OrderSource;
  posInvoiceId?: string;
  posInvoiceNumber?: string;
  /** Set when the order came in through the public API (e.g. from the online store). */
  channel?: string;
  utm?: OrderUtm;
  /** The other system's own order id — unique per channel, used to make retries safe. */
  externalId?: string;

  /**
   * Set on an exchange order: the delivered order it replaces. `credit` is the value of the goods coming
   * back (already paid on the original order), so the customer's COD is items − credit + delivery charge.
   */
  exchange?: { originalOrderId: string; originalOrderNumber: string; credit: number };
  /** Set on the delivered order once exchange order(s) have been raised against it. */
  exchangedTo?: { orderId: string; orderNumber: string }[];
  /**
   * Product value that moved to a delivered exchange order. Written once that exchange parcel is Delivered;
   * until then the original order keeps its full amounts. The original order then keeps only its delivery charge.
   */
  exchangeMoved?: number;

  courier: CourierInfo;
  delivery: DeliveryResult;
  returnInfo: ReturnInfo;
  cancellation: CancellationInfo;
  activity: ActivityEntry[];
  exchanges?: OrderExchange[];

  createdAt: string;
  updatedAt: string;
}
