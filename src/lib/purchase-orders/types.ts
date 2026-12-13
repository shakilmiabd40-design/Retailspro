export type POStatus = "draft" | "approved" | "sent" | "partially_received" | "received" | "cancelled";

export interface POItem {
  id: string;
  productId: string;
  productName: string;
  variantId: string;
  color: string;
  size: string;
  sku: string;
  qtyOrdered: number;
  qtyReceived: number;
  unitCost: number;
}

export interface ReceivingLine {
  variantId: string;
  qty: number;
  unitCost: number;
}

export interface ReceivingEntry {
  id: string;
  date: string;
  items: ReceivingLine[];
  note?: string;
}

/** How the shop paid the supplier. Each method is backed by a chart-of-accounts code. */
export type PoPaymentMethod = "cash" | "bank" | "mobile_banking";

/** One (possibly partial) payment made against a purchase order. Several can exist per PO. */
export interface PoPayment {
  id: string;
  /** Payment day, YYYY-MM-DD. */
  date: string;
  amount: number;
  method: PoPaymentMethod;
  /** Transaction id, cheque number or bKash reference. */
  reference?: string;
  note?: string;
  createdAt: string;
  createdBy?: string;
}

export interface PurchaseOrder {
  id: string;
  poNumber: string;
  supplierId: string;
  status: POStatus;
  poDate: string;
  expectedDate?: string;
  notes?: string;
  items: POItem[];
  shippingCost: number;
  discount: number;
  receivings: ReceivingEntry[];
  /** Partial/full supplier payments. Older records have none, so read it through `poPayments()`. */
  payments?: PoPayment[];
  createdAt: string;
  updatedAt: string;
}
