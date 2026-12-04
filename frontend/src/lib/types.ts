export type Role = 'admin' | 'staff';
/** Bullion = raw silver kept and traded by weight. */
export type Category = 'Tumbler' | 'Chain' | 'Anklet' | 'Ring' | 'Bullion';
export type Metal = 'gold' | 'silver';
export type PartyType = 'party' | 'shopkeeper' | 'line_member';
export type PaymentStatus = 'paid' | 'partial' | 'unpaid';
/** 'silver_account' is never chosen by staff: it marks a wholesale bill balance moved to the silver account. */
export type PaymentMethod = 'cash' | 'card' | 'upi' | 'bank_transfer' | 'cheque' | 'other' | 'silver_account';
export type GstType = 'none' | 'cgst_sgst' | 'igst';
/** GST on jewellery: 3% (CGST 1.5% + SGST 1.5% within Tamil Nadu, or IGST 3% for other states). */
export const GST_RATE = '3';
export const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
/** Older invoices have no gst_type; any GST on them was CGST + SGST. */
export const gstTypeOf = (inv: { gstType?: GstType; gstRate: string }): GstType =>
  Number(inv.gstRate) > 0 ? (inv.gstType && inv.gstType !== 'none' ? inv.gstType : 'cgst_sgst') : 'none';
/** Old item the customer gives in exchange. net_weight = weight − less_weight; amount = net × touch% × rate / 100. */
export interface ExchangeItem {
  kind?: 'item' | 'silver';
  item_name: string;
  category?: Category | null;
  metal?: Metal | null;
  product_id?: number | null;
  description: string | null;
  weight: string;
  less_weight: string;
  net_weight: string;
  touch: string;
  rate: string;
  amount: string;
}
export type StockUnit = 'piece' | 'gram';
export const STOCK_UNITS: StockUnit[] = ['piece', 'gram'];
/** True when the product's stock is a weight in grams (sold by weight). */
export const byWeight = (p: { stockUnit?: StockUnit } | null | undefined) => p?.stockUnit === 'gram';
export type MovementType = 'inward' | 'outward' | 'sold' | 'returned';

export const CATEGORIES: Category[] = ['Tumbler', 'Chain', 'Anklet', 'Ring', 'Bullion'];
export const METALS: Metal[] = ['silver', 'gold'];
export const PARTY_TYPES: PartyType[] = ['party', 'shopkeeper', 'line_member'];
export const PAYMENT_METHODS: PaymentMethod[] = ['cash', 'upi', 'card', 'bank_transfer', 'cheque', 'other'];

export interface User {
  id: number;
  name: string;
  email: string;
  role: Role;
}

export interface GoldRate {
  id: number;
  goldRatePerGram: string;
  silverRatePerGram: string;
  effectiveDate: string;
  createdAt: string;
  updatedByName?: string | null;
}

export interface Customer {
  id: number;
  name: string;
  /** Corrected Tamil / Hindi spelling; empty = converted automatically. */
  nameTa?: string | null;
  nameHi?: string | null;
  email: string | null;
  mobileNumber: string;
  createdAt: string;
  invoiceCount?: number;
  totalPurchases?: string;
  lastPurchase?: string | null;
}

export interface CustomerDetail extends Customer {
  stats: { invoice_count: number; total_purchases: string; outstanding: string };
  invoices: {
    id: number;
    invoice_number: string;
    invoice_date: string;
    total_weight: string;
    grand_total: string;
    amount_paid: string;
    payment_status: PaymentStatus;
  }[];
  purchasedProducts: {
    id: number;
    product_name: string;
    category: Category;
    metal: Metal;
    weight: string;
    quantity: number;
    total_amount: string;
    invoice_number: string;
    invoice_date: string;
    invoice_id: number;
  }[];
}

export interface Product {
  id: number;
  productName: string;
  category: Category;
  metal: Metal;
  description: string | null;
  weight: string;
  quantity: number;
  /** Per piece, or per gram when stockUnit is 'gram'. */
  purchasePrice: string;
  /** 'piece' = counted in pieces (quantity); 'gram' = sold by weight, stock in grams (stockWeight). */
  stockUnit: StockUnit;
  stockWeight: string;
  createdAt: string;
  updatedAt: string;
}

export interface Party {
  id: number;
  name: string;
  mobile_number: string;
  email: string | null;
  address: string | null;
  party_type: PartyType;
  is_active: boolean;
  created_at: string;
  stock_issued: number | string;
  stock_sold: number | string;
  stock_returned: number | string;
  stock_remaining: number | string;
  sales_total: string;
  outstanding: string;
  /** Pure silver still owed, in grams (silver account). */
  silver_outstanding?: string;
}

export interface InvoiceItem {
  id: number;
  productId: number | null;
  productName: string;
  category: Category;
  metal: Metal;
  description: string | null;
  weight: string;
  quantity: number;
  goldRate: string;
  goldAmount: string;
  makingCharges: string;
  discount: string;
  totalAmount: string;
  /** Silver bills: purity % of the line and its pure weight (grams). */
  touch?: string | null;
  pureWeight?: string | null;
}

export interface Invoice {
  id: number;
  invoiceNumber: string;
  invoiceType: 'retail' | 'wholesale';
  invoiceDate: string;
  goldRatePerGram: string;
  silverRatePerGram: string;
  totalWeight: string;
  goldAmount: string;
  makingCharges: string;
  subtotal: string;
  itemDiscount: string;
  overallDiscount: string;
  discount: string;
  gstRate: string;
  gstAmount: string;
  /** 'cgst_sgst' = Tamil Nadu (split half/half), 'igst' = other state. Missing on older data = by rate. */
  gstType?: GstType;
  sellerGstin?: string | null;
  customerGstin?: string | null;
  /** Old items taken in exchange; their total (exchangeAmount) is already deducted from grandTotal. */
  exchangeItems?: ExchangeItem[];
  exchangeAmount?: string;
  /** Silver bill (shopkeeper / line member): its own pure-silver balance, in grams. */
  silverBill?: { original_pure: string; taken_pure?: string; pure_credit: string; pure_outstanding: string; amount_outstanding?: string } | null;
  /** Child bill: its parent silver bill. Parent bill: its child bills. */
  parentInvoice?: { id: number; invoiceNumber: string; invoiceDate: string } | null;
  childInvoices?: { id: number; invoiceNumber: string; invoiceDate: string }[];
  /** Section B of a child bill (and anything returned with a parent bill), with receipts. */
  silverReturns?: SilverReturnRow[];
  grandTotal: string;
  amountPaid: string;
  paymentStatus: PaymentStatus;
  notes: string | null;
  createdByName: string | null;
  customer: { id: number; name: string; nameTa?: string | null; nameHi?: string | null; mobileNumber: string; email: string | null } | null;
  party: { id: number; name: string; mobileNumber: string; email: string | null; address: string | null; partyType: PartyType } | null;
  items: InvoiceItem[];
  payments: {
    id: number;
    amount: string;
    paymentMethod: PaymentMethod;
    paymentDate: string;
    paymentReference: string | null;
    receivedByName: string | null;
  }[];
}

export interface InvoiceRow {
  id: number;
  invoice_number: string;
  invoice_type: 'retail' | 'wholesale';
  invoice_date: string;
  total_weight: string;
  grand_total: string;
  amount_paid: string;
  payment_status: PaymentStatus;
  gst_amount?: string;
  owner_name: string;
  owner_name_ta?: string | null;
  owner_name_hi?: string | null;
  owner_mobile: string;
}

export interface DistributionItem {
  id: number;
  productId: number;
  productName: string;
  category: Category;
  metal: Metal;
  quantityIssued: number;
  quantitySold: number;
  quantityReturned: number;
  remaining: number;
  weight: string;
  /** Purity % of the issued pieces and their pure weight (grams), when recorded. */
  touch?: string | null;
  pureWeight?: string | null;
}

export interface Distribution {
  id: number;
  party_id: number;
  party_name: string;
  party_type: PartyType;
  party_mobile?: string;
  line_member_id: number | null;
  line_member_name: string | null;
  issued_by_name: string | null;
  received_by: string | null;
  total_items_issued: number;
  distribution_date: string;
  last_return_date: string | null;
  status: 'open' | 'partially_settled' | 'closed';
  purpose: string | null;
  remarks: string | null;
  items: DistributionItem[];
  history: Movement[];
}

export interface DistributionRow {
  id: number;
  distribution_date: string;
  status: Distribution['status'];
  purpose: string | null;
  total_items_issued: number;
  last_return_date: string | null;
  received_by: string | null;
  party_id: number;
  party_name: string;
  party_type: PartyType;
  line_member_name: string | null;
  issued_by_name: string | null;
  total_sold: number | string;
  total_returned: number | string;
  total_remaining: number | string;
  total_weight: string;
}

export interface Movement {
  id: number;
  movement_type: MovementType;
  quantity: number;
  weight: string;
  movement_date: string;
  remarks: string | null;
  product_name: string;
  category?: Category;
  created_by_name?: string | null;
  to_party_name?: string | null;
  from_party_name?: string | null;
  reference_type?: string | null;
  reference_id?: number | null;
  invoice_number?: string | null;
  unit_price?: string | null;
  supplier_details?: string | null;
}

/* ------------------------------------------------ Wholesale silver accounts --- */

export type SilverEntryType = 'purchase' | 'issue' | 'bill' | 'adjust_add' | 'cash' | 'return' | 'product_return' | 'adjust_less';

export interface SilverEntry {
  id: number;
  entry_type: SilverEntryType;
  direction: 'debit' | 'credit';
  entry_date: string;
  gross_weight: string | null;
  touch: string | null;
  amount: string | null;
  silver_rate: string | null;
  pure_weight: string;
  pieces: number | null;
  /** Payment / silver return / adjustment receipt, and the bill it belongs to. */
  receipt_number?: string | null;
  invoice_id?: number | null;
  invoice_number?: string | null;
  distribution_id: number | null;
  notes: string | null;
  created_by_name: string | null;
  /** e.g. "2000.000 g × 85% ÷ 100 = 1700.0000 g" */
  working: string;
  balance_after: string;
  /** Running rupee balance (silver bills). */
  amount_balance_after?: string;
}

export interface SilverSummary {
  pure_debit: string;
  pure_credit: string;
  pure_outstanding: string;
  gross_given: string;
  gross_received: string;
  cash_total: string;
  cash_pure: string;
  return_pure: string;
  product_return_pure: string;
  /** Rupees owed on silver bills (billed − cash − value of silver returned). */
  amount_outstanding?: string;
}

export interface SettlementProduct {
  product_id: number;
  product_name: string;
  category: Category;
  issued: number;
  sold: number;
  returned: number;
  remaining: number;
  gross_weight: string;
  pure_weight: string;
}

export interface SettlementSummary {
  products: SettlementProduct[];
  silver: { pure_debit: string; pure_credit: string; cash_received: string; entries: number; pure_outstanding: string };
  money: { bills: number; total: string; paid: string; outstanding: string };
  pieces_remaining: number;
  since?: string | null;
}

export interface SettlementCheck {
  canSettle: boolean;
  since: string | null;
  previousReceipt: string | null;
  checks: { key: 'pieces' | 'silver' | 'money' | 'activity'; ok: boolean; value: string }[];
  summary: SettlementSummary;
}

export interface Settlement {
  id: number;
  receipt_number: string;
  party_id: number;
  party_name: string;
  party_mobile: string;
  party_type: PartyType;
  party_address: string | null;
  settled_at: string;
  summary: SettlementSummary;
  notes: string | null;
  created_by_name: string | null;
}

/* ---------------------------------------------------------- Silver bills --- */

export interface BillSummary {
  original_pure: string;
  original_gross: string;
  adjust_add: string;
  adjust_less: string;
  cash_pure: string;
  cash_total: string;
  return_pure: string;
  return_gross: string;
  pure_credit: string;
  pure_outstanding: string;
}

export interface PartyBill {
  id: number;
  invoice_number: string;
  invoice_date: string;
  total_weight: string;
  grand_total: string;
  original_pure: string;
  pure_credit: string;
  pure_outstanding: string;
  transactions: number | string;
  children?: number | string;
  amount_outstanding?: string;
}

export interface SilverReceipt extends SilverEntry {
  party_id: number;
  party_name: string;
  party_mobile: string;
  party_type: PartyType;
  party_address: string | null;
  invoice_date: string | null;
  balance_before: string;
  balance_after: string;
  /** Running rupee balance (silver bills). */
  amount_balance_after?: string;
}

export interface SilverReturnRow {
  id: number;
  receipt_number: string | null;
  entry_type: 'cash' | 'return' | 'product_return';
  entry_date: string;
  gross_weight: string | null;
  touch: string | null;
  pure_weight: string;
  amount: string | null;
  silver_rate: string | null;
  pieces: number | null;
  notes: string | null;
}

/** Both balances of a parent bill and its child bills, and how they are made up. */
export interface BillGroupSummary extends BillSummary {
  root_id: number;
  original_amount: string;
  taken_pure: string;
  taken_gross: string;
  taken_amount: string;
  adjust_add_amount: string;
  adjust_less_amount: string;
  return_value: string;
  product_return_pure: string;
  product_return_gross: string;
  product_return_value: string;
  amount_outstanding: string;
}

export interface ChildBillRow {
  id: number;
  invoice_number: string;
  invoice_date: string;
  total_weight: string;
  grand_total: string;
  taken_pure: string;
  returned_pure: string;
  cash: string;
  returned_gross: string;
}
