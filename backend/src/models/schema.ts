/**
 * Drizzle ORM table definitions. These mirror database/schema.sql exactly;
 * the SQL file (applied through backend/migrations) is the source of truth
 * for constraints and indexes.
 */
import {
  pgTable,
  integer,
  varchar,
  text,
  boolean,
  numeric,
  timestamp,
  jsonb,
  smallint,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

/** One old item taken in exchange, as stored on the invoice. */
export interface ExchangeItemRow {
  kind?: 'item' | 'silver';
  item_name: string;
  category?: string | null;
  metal?: string | null;
  product_id?: number | null;
  description: string | null;
  weight: string;
  less_weight: string;
  net_weight: string;
  touch: string;
  rate: string;
  amount: string;
  /** Category Others only: pieces received (the weights are for all of them together). */
  quantity?: number;
  /** Category Others only: purity as marked or stated (925, 22K). The value is worked out from the touch. */
  purity?: string | null;
}

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const users = pgTable('users', {
  id: integer('id').primaryKey().generatedByDefaultAsIdentity(),
  name: varchar('name', { length: 120 }).notNull(),
  email: varchar('email', { length: 255 }).notNull().unique(),
  passwordHash: varchar('password_hash', { length: 255 }).notNull(),
  mobileNumber: varchar('mobile_number', { length: 15 }),
  role: varchar('role', { length: 20 }).notNull().default('staff'),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const customers = pgTable('customers', {
  id: integer('id').primaryKey().generatedByDefaultAsIdentity(),
  name: varchar('name', { length: 120 }).notNull(),
  /** Corrected Tamil / Hindi spelling; empty = the app converts `name` automatically. */
  nameTa: varchar('name_ta', { length: 120 }),
  nameHi: varchar('name_hi', { length: 120 }),
  email: varchar('email', { length: 255 }),
  mobileNumber: varchar('mobile_number', { length: 10 }).notNull().unique(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const goldRates = pgTable('gold_rates', {
  id: integer('id').primaryKey().generatedByDefaultAsIdentity(),
  goldRatePerGram: numeric('gold_rate_per_gram', { precision: 12, scale: 2 }).notNull(),
  silverRatePerGram: numeric('silver_rate_per_gram', { precision: 12, scale: 2 }).notNull(),
  // False when the admin left gold blank and the previous gold rate was carried forward.
  goldEntered: boolean('gold_entered').notNull().default(true),
  effectiveDate: ts('effective_date').notNull().defaultNow(),
  updatedBy: integer('updated_by').references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const products = pgTable('products', {
  id: integer('id').primaryKey().generatedByDefaultAsIdentity(),
  productName: varchar('product_name', { length: 150 }).notNull(),
  category: varchar('category', { length: 20 }).notNull(),
  metal: varchar('metal', { length: 10 }).notNull().default('gold'),
  description: text('description'),
  weight: numeric('weight', { precision: 10, scale: 3 }).notNull().default('0'),
  quantity: integer('quantity').notNull().default(0),
  purchasePrice: numeric('purchase_price', { precision: 12, scale: 2 }).notNull().default('0'),
  /** 'piece' = stock counted in pieces (quantity); 'gram' = sold by weight, stock in grams (stockWeight). */
  stockUnit: varchar('stock_unit', { length: 10 }).notNull().default('piece'),
  stockWeight: numeric('stock_weight', { precision: 12, scale: 3 }).notNull().default('0'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  /** Given by the database (SMJ00000001, ...); one per design and never changed, so printed labels stay valid. */
  barcode: varchar('barcode', { length: 20 })
    .notNull()
    .unique()
    .default(sql`('SMJ' || lpad(nextval('product_barcode_seq')::text, 8, '0'))`),
});

/**
 * One row per piece of a product counted in pieces, each with its own barcode (SMJP00000001, ...).
 * A database trigger keeps the pieces in stock equal to products.quantity; see stockService.
 */
export const productPieces = pgTable('product_pieces', {
  id: integer('id').primaryKey().generatedByDefaultAsIdentity(),
  productId: integer('product_id')
    .notNull()
    .references(() => products.id, { onDelete: 'cascade' }),
  barcode: varchar('barcode', { length: 20 })
    .notNull()
    .unique()
    .default(sql`('SMJP' || lpad(nextval('piece_barcode_seq')::text, 8, '0'))`),
  /** in_stock | out (sold, issued or scanned out). */
  status: varchar('status', { length: 10 }).notNull().default('in_stock'),
  /** Why it last went out (invoice | distribution | scan); kept when it comes back, to give the same piece out again. */
  outReferenceType: varchar('out_reference_type', { length: 30 }),
  outReferenceId: integer('out_reference_id'),
  outAt: ts('out_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const wholesaleParties = pgTable('wholesale_parties', {
  id: integer('id').primaryKey().generatedByDefaultAsIdentity(),
  name: varchar('name', { length: 150 }).notNull(),
  mobileNumber: varchar('mobile_number', { length: 10 }).notNull(),
  email: varchar('email', { length: 255 }),
  address: text('address'),
  partyType: varchar('party_type', { length: 20 }).notNull(),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const invoices = pgTable('invoices', {
  id: integer('id').primaryKey().generatedByDefaultAsIdentity(),
  invoiceNumber: varchar('invoice_number', { length: 30 }).notNull().unique(),
  customerId: integer('customer_id').references(() => customers.id),
  partyId: integer('party_id').references(() => wholesaleParties.id),
  /** Child bill: the parent silver bill it belongs to. */
  parentInvoiceId: integer('parent_invoice_id').references((): AnyPgColumn => invoices.id),
  invoiceType: varchar('invoice_type', { length: 10 }).notNull(),
  invoiceDate: ts('invoice_date').notNull().defaultNow(),
  goldRateId: integer('gold_rate_id').references(() => goldRates.id),
  goldRatePerGram: numeric('gold_rate_per_gram', { precision: 12, scale: 2 }).notNull(),
  silverRatePerGram: numeric('silver_rate_per_gram', { precision: 12, scale: 2 }).notNull(),
  totalWeight: numeric('total_weight', { precision: 12, scale: 3 }).notNull().default('0'),
  goldAmount: numeric('gold_amount', { precision: 14, scale: 2 }).notNull().default('0'),
  makingCharges: numeric('making_charges', { precision: 14, scale: 2 }).notNull().default('0'),
  subtotal: numeric('subtotal', { precision: 14, scale: 2 }).notNull().default('0'),
  itemDiscount: numeric('item_discount', { precision: 14, scale: 2 }).notNull().default('0'),
  overallDiscount: numeric('overall_discount', { precision: 14, scale: 2 }).notNull().default('0'),
  discount: numeric('discount', { precision: 14, scale: 2 }).notNull().default('0'),
  gstRate: numeric('gst_rate', { precision: 5, scale: 2 }).notNull().default('0'),
  gstAmount: numeric('gst_amount', { precision: 14, scale: 2 }).notNull().default('0'),
  /** 'none' | 'cgst_sgst' (Tamil Nadu) | 'igst' (other state). */
  gstType: varchar('gst_type', { length: 10 }).notNull().default('none'),
  sellerGstin: varchar('seller_gstin', { length: 15 }),
  customerGstin: varchar('customer_gstin', { length: 15 }),
  /** Old items taken in exchange: { item_name, description, weight, less_weight, net_weight, touch, rate, amount }[]. */
  exchangeItems: jsonb('exchange_items').$type<ExchangeItemRow[]>().notNull().default([]),
  exchangeAmount: numeric('exchange_amount', { precision: 14, scale: 2 }).notNull().default('0'),
  grandTotal: numeric('grand_total', { precision: 14, scale: 2 }).notNull().default('0'),
  amountPaid: numeric('amount_paid', { precision: 14, scale: 2 }).notNull().default('0'),
  paymentStatus: varchar('payment_status', { length: 10 }).notNull().default('unpaid'),
  notes: text('notes'),
  createdBy: integer('created_by').references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const invoiceItems = pgTable('invoice_items', {
  id: integer('id').primaryKey().generatedByDefaultAsIdentity(),
  invoiceId: integer('invoice_id').notNull().references(() => invoices.id, { onDelete: 'cascade' }),
  productId: integer('product_id').references(() => products.id),
  productName: varchar('product_name', { length: 150 }).notNull(),
  category: varchar('category', { length: 20 }).notNull(),
  metal: varchar('metal', { length: 10 }).notNull().default('gold'),
  description: text('description'),
  weight: numeric('weight', { precision: 10, scale: 3 }).notNull(),
  quantity: integer('quantity').notNull(),
  goldRate: numeric('gold_rate', { precision: 12, scale: 2 }).notNull(),
  goldAmount: numeric('gold_amount', { precision: 14, scale: 2 }).notNull(),
  makingCharges: numeric('making_charges', { precision: 14, scale: 2 }).notNull().default('0'),
  discount: numeric('discount', { precision: 14, scale: 2 }).notNull().default('0'),
  totalAmount: numeric('total_amount', { precision: 14, scale: 2 }).notNull(),
  /** Silver bills: purity % of the line and its pure weight (weight x quantity x touch / 100, grams). */
  touch: numeric('touch', { precision: 5, scale: 2 }),
  pureWeight: numeric('pure_weight', { precision: 14, scale: 4 }),
});

export const wholesaleDistributions = pgTable('wholesale_distributions', {
  id: integer('id').primaryKey().generatedByDefaultAsIdentity(),
  partyId: integer('party_id').notNull().references(() => wholesaleParties.id),
  lineMemberId: integer('line_member_id').references(() => wholesaleParties.id),
  issuedBy: integer('issued_by').references(() => users.id),
  receivedBy: varchar('received_by', { length: 120 }),
  totalItemsIssued: integer('total_items_issued').notNull(),
  distributionDate: ts('distribution_date').notNull().defaultNow(),
  lastReturnDate: ts('last_return_date'),
  status: varchar('status', { length: 20 }).notNull().default('open'),
  purpose: varchar('purpose', { length: 255 }),
  remarks: text('remarks'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const wholesaleDistributionItems = pgTable('wholesale_distribution_items', {
  id: integer('id').primaryKey().generatedByDefaultAsIdentity(),
  distributionId: integer('distribution_id')
    .notNull()
    .references(() => wholesaleDistributions.id, { onDelete: 'cascade' }),
  productId: integer('product_id').notNull().references(() => products.id),
  quantityIssued: integer('quantity_issued').notNull(),
  quantitySold: integer('quantity_sold').notNull().default(0),
  quantityReturned: integer('quantity_returned').notNull().default(0),
  weight: numeric('weight', { precision: 12, scale: 3 }).notNull().default('0'),
  /** Purity % of the issued pieces; pureWeight = weight x touch / 100 (grams). */
  touch: numeric('touch', { precision: 5, scale: 2 }),
  pureWeight: numeric('pure_weight', { precision: 14, scale: 4 }),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const SILVER_ENTRY_TYPES = ['purchase', 'issue', 'bill', 'adjust_add', 'cash', 'return', 'product_return', 'adjust_less'] as const;
export type SilverEntryType = (typeof SILVER_ENTRY_TYPES)[number];
/** Entries that add to what the party owes; the others reduce it. */
export const SILVER_DEBITS: readonly SilverEntryType[] = ['purchase', 'issue', 'bill', 'adjust_add'];

/** Pure-silver account of a wholesale party (kept apart from the money ledger). Weights in grams. */
export const silverLedger = pgTable('silver_ledger', {
  id: integer('id').primaryKey().generatedByDefaultAsIdentity(),
  partyId: integer('party_id').notNull().references(() => wholesaleParties.id),
  entryType: varchar('entry_type', { length: 20 }).notNull(),
  entryDate: ts('entry_date').notNull().defaultNow(),
  grossWeight: numeric('gross_weight', { precision: 14, scale: 3 }),
  touch: numeric('touch', { precision: 5, scale: 2 }),
  amount: numeric('amount', { precision: 14, scale: 2 }),
  /** Rs per gram, 5 decimals (a per-kg rate / 1000 kept exact). */
  silverRate: numeric('silver_rate', { precision: 16, scale: 5 }),
  pureWeight: numeric('pure_weight', { precision: 14, scale: 4 }).notNull(),
  distributionId: integer('distribution_id').references(() => wholesaleDistributions.id),
  /** 'bill' entries: the wholesale bill whose unpaid balance was moved here. */
  invoiceId: integer('invoice_id').references(() => invoices.id),
  pieces: integer('pieces'),
  notes: text('notes'),
  clientRef: varchar('client_ref', { length: 64 }).unique(),
  /** Payment / silver return / adjustment receipt number, e.g. SMJ-PR-2026-00001. */
  receiptNumber: varchar('receipt_number', { length: 30 }).unique(),
  createdBy: integer('created_by').references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
});

/** Final "Nil bill" for a wholesale party: a snapshot taken when everything is cleared. */
export const wholesaleSettlements = pgTable('wholesale_settlements', {
  id: integer('id').primaryKey().generatedByDefaultAsIdentity(),
  receiptNumber: varchar('receipt_number', { length: 30 }).notNull().unique(),
  partyId: integer('party_id').notNull().references(() => wholesaleParties.id),
  settledAt: ts('settled_at').notNull().defaultNow(),
  summary: jsonb('summary').notNull(),
  notes: text('notes'),
  createdBy: integer('created_by').references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const stockMovements = pgTable('stock_movements', {
  id: integer('id').primaryKey().generatedByDefaultAsIdentity(),
  productId: integer('product_id').notNull().references(() => products.id),
  movementType: varchar('movement_type', { length: 10 }).notNull(),
  quantity: integer('quantity').notNull(),
  weight: numeric('weight', { precision: 12, scale: 3 }).notNull().default('0'),
  unitPrice: numeric('unit_price', { precision: 12, scale: 2 }),
  supplierDetails: text('supplier_details'),
  fromPartyId: integer('from_party_id').references(() => wholesaleParties.id),
  toPartyId: integer('to_party_id').references(() => wholesaleParties.id),
  referenceType: varchar('reference_type', { length: 30 }),
  referenceId: integer('reference_id'),
  movementDate: ts('movement_date').notNull().defaultNow(),
  createdBy: integer('created_by').references(() => users.id),
  remarks: text('remarks'),
  createdAt: ts('created_at').notNull().defaultNow(),
  /** The code scanned (referenceType 'scan'). */
  barcode: varchar('barcode', { length: 20 }),
});

export const payments = pgTable('payments', {
  id: integer('id').primaryKey().generatedByDefaultAsIdentity(),
  invoiceId: integer('invoice_id').notNull().references(() => invoices.id),
  amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
  paymentMethod: varchar('payment_method', { length: 20 }).notNull(),
  paymentDate: ts('payment_date').notNull().defaultNow(),
  paymentReference: varchar('payment_reference', { length: 120 }),
  receivedBy: integer('received_by').references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
});

/** Retail "Others" line: bought from another shop for the customer. Internal only, never on the bill. */
export const externalPurchases = pgTable('external_purchases', {
  id: integer('id').primaryKey().generatedByDefaultAsIdentity(),
  purchaseNumber: varchar('purchase_number', { length: 30 }).notNull().unique(),
  invoiceId: integer('invoice_id').notNull().references(() => invoices.id, { onDelete: 'cascade' }),
  invoiceItemId: integer('invoice_item_id').unique().references(() => invoiceItems.id, { onDelete: 'set null' }),
  productName: varchar('product_name', { length: 150 }).notNull(),
  supplierName: varchar('supplier_name', { length: 150 }).notNull(),
  metal: varchar('metal', { length: 10 }).notNull(),
  /** Per piece, as on the bill line. */
  weight: numeric('weight', { precision: 10, scale: 3 }).notNull(),
  quantity: integer('quantity').notNull(),
  /** Empty while the product has not been bought yet (status pending). */
  purchaseDate: ts('purchase_date'),
  status: varchar('status', { length: 10 }).notNull().default('pending'),
  notes: text('notes'),
  createdBy: integer('created_by').references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** An old item from another shop taken in exchange: the details of its product (category Others). */
export const productExchangeDetails = pgTable('product_exchange_details', {
  productId: integer('product_id').primaryKey().references(() => products.id, { onDelete: 'cascade' }),
  invoiceId: integer('invoice_id').notNull().references(() => invoices.id),
  pieces: integer('pieces').notNull(),
  /** Weights of all the pieces together, in grams. */
  grossWeight: numeric('gross_weight', { precision: 12, scale: 3 }).notNull(),
  lessWeight: numeric('less_weight', { precision: 12, scale: 3 }).notNull().default('0'),
  netWeight: numeric('net_weight', { precision: 12, scale: 3 }).notNull(),
  touch: numeric('touch', { precision: 5, scale: 2 }).notNull(),
  purity: varchar('purity', { length: 20 }),
  pureWeight: numeric('pure_weight', { precision: 14, scale: 4 }).notNull(),
  rate: numeric('rate', { precision: 12, scale: 2 }).notNull(),
  value: numeric('value', { precision: 14, scale: 2 }).notNull(),
  receivedDate: ts('received_date').notNull(),
});

/** Shop details printed on bills (single row, id = 1). */
export const storeSettings = pgTable('store_settings', {
  id: smallint('id').primaryKey().default(1),
  name: varchar('name', { length: 120 }).notNull(),
  address: varchar('address', { length: 300 }),
  phone: varchar('phone', { length: 20 }),
  email: varchar('email', { length: 255 }),
  gstin: varchar('gstin', { length: 15 }),
  updatedBy: integer('updated_by').references(() => users.id),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** Bullion = raw silver (or gold) kept and traded by weight. */
export const CATEGORIES = ['Tumbler', 'Chain', 'Anklet', 'Ring', 'Bullion'] as const;
/**
 * Products from outside the shop's catalogue: bought from another shop for a customer (retail bill) or
 * received in an old item exchange. Never chosen for stock inward / new products, so it is kept apart.
 */
export const OTHERS = 'Others' as const;
export const ALL_CATEGORIES = [...CATEGORIES, OTHERS] as const;
export const EXTERNAL_STATUSES = ['pending', 'purchased', 'delivered', 'completed'] as const;
export const METALS = ['gold', 'silver'] as const;
export const PARTY_TYPES = ['party', 'shopkeeper', 'line_member'] as const;
export const USER_ROLES = ['admin', 'staff', 'party', 'shopkeeper', 'line_member'] as const;
export const STOCK_UNITS = ['piece', 'gram'] as const;
export const PAYMENT_METHODS = ['cash', 'card', 'upi', 'bank_transfer', 'cheque', 'other'] as const;
