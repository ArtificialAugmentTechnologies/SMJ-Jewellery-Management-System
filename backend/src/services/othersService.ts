/**
 * "Others": products from outside the shop's catalogue.
 *  - retail lines bought from another shop for a customer -> external_purchases (internal tracking)
 *  - old items from other shops taken in exchange         -> products (category Others) + their details
 */
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { DbOrTx, Tx } from '../config/db.js';
import { OTHERS, externalPurchases, invoices, productExchangeDetails, products, type ExchangeItemRow } from '../models/schema.js';
import { badRequest, conflict } from '../utils/errors.js';
import { fromMilligrams, fromPaise, toMilligrams, toPaise } from '../utils/money.js';
import { fromPureUnits, pureFromGross } from '../utils/silver.js';
import { recordMovement } from './stockService.js';

interface Bill {
  id: number;
  invoiceNumber: string;
  invoiceType: string;
  invoiceDate: Date;
}

/* ------------------------------------------ Bought from another shop --- */

/**
 * Adds the tracking record of an "Others" bill line, or updates the one it already has. An edit
 * rewrites every bill line, which unlinks the records (invoice_item_id = null); a line that sends
 * its record's id takes it back, so editing never adds a second one.
 */
export async function saveExternalPurchase(
  tx: Tx,
  bill: Bill,
  line: {
    id: number;
    productName: string;
    metal: string;
    weight: string;
    quantity: number;
    supplier_name?: string | null;
    purchase_date?: Date | null;
    external_purchase_id?: number | null;
  },
  userId: number,
) {
  if (bill.invoiceType !== 'retail') throw badRequest('others_retail_only', 'Products from other shops can only be sold on a retail bill');
  const fields = {
    invoiceItemId: line.id,
    productName: line.productName,
    metal: line.metal,
    weight: line.weight,
    quantity: line.quantity,
  };
  if (line.external_purchase_id) {
    const [current] = await tx
      .select()
      .from(externalPurchases)
      .where(
        and(
          eq(externalPurchases.id, line.external_purchase_id),
          eq(externalPurchases.invoiceId, bill.id),
          isNull(externalPurchases.invoiceItemId),
        ),
      );
    if (current) {
      // The bill form only says whether it has been bought; delivered / completed are set on the tracking page.
      const open = current.status === 'pending' || current.status === 'purchased';
      const date = line.purchase_date;
      await tx
        .update(externalPurchases)
        .set({
          ...fields,
          supplierName: line.supplier_name || current.supplierName,
          ...(date ? { purchaseDate: date, status: open ? 'purchased' : current.status } : {}),
          ...(date === null && open ? { purchaseDate: null, status: 'pending' } : {}),
          updatedAt: new Date(),
        })
        .where(eq(externalPurchases.id, current.id));
      return;
    }
  }
  if (!line.supplier_name) throw badRequest('supplier_required', `Enter the supplier shop name for "${line.productName}"`);
  const seq = await tx.execute<{ n: string }>(sql`SELECT nextval('external_purchase_seq')::text AS n`);
  await tx.insert(externalPurchases).values({
    ...fields,
    purchaseNumber: `SMJ-X-${bill.invoiceDate.getFullYear()}-${String(seq.rows[0].n).padStart(5, '0')}`,
    invoiceId: bill.id,
    supplierName: line.supplier_name,
    purchaseDate: line.purchase_date ?? null,
    status: line.purchase_date ? 'purchased' : 'pending',
    createdBy: userId,
  });
}

/** After an edit: removes the records whose line is no longer on the bill. */
export async function deleteOrphanedPurchases(tx: Tx, invoiceId: number) {
  await tx.delete(externalPurchases).where(and(eq(externalPurchases.invoiceId, invoiceId), isNull(externalPurchases.invoiceItemId)));
}

/** Bill line id -> tracking record id. */
export async function externalPurchaseIds(db: DbOrTx, invoiceId: number) {
  const rows = await db
    .select({ id: externalPurchases.id, itemId: externalPurchases.invoiceItemId })
    .from(externalPurchases)
    .where(eq(externalPurchases.invoiceId, invoiceId));
  return new Map(rows.map((r) => [r.itemId, r.id]));
}

/* -------------------------------------------------- Taken in exchange --- */

const isOthers = (e: ExchangeItemRow) => e.category === OTHERS && e.kind !== 'silver';
const COMPARED = ['item_name', 'metal', 'description', 'weight', 'less_weight', 'touch', 'rate', 'quantity'] as const;

/**
 * Keeps the products (category Others) of a bill's exchange in step with its exchange items:
 * a new item is added to stock, a changed one updates its product, a removed one leaves stock.
 * The bill's items carry their product_id, so saving a bill again never adds a product twice.
 * Returns the items with their product ids (the same array when there is nothing to do).
 */
export async function syncExchangeProducts(tx: Tx, bill: Bill, items: ExchangeItemRow[], before: ExchangeItemRow[], userId: number) {
  if (!items.some(isOthers) && !before.some(isOthers)) return items;
  const rows = await tx
    .select({ detail: productExchangeDetails, stock: products.quantity })
    .from(productExchangeDetails)
    .innerJoin(products, eq(products.id, productExchangeDetails.productId))
    .where(eq(productExchangeDetails.invoiceId, bill.id))
    .for('update');
  const existing = new Map(rows.map((r) => [r.detail.productId, r]));
  const move = (productId: number, movementType: 'inward' | 'outward', quantity: number, weight: string, remarks: string) =>
    recordMovement(tx, {
      productId,
      movementType,
      quantity,
      weight,
      referenceType: 'invoice',
      referenceId: bill.id,
      movementDate: movementType === 'inward' ? bill.invoiceDate : new Date(),
      createdBy: userId,
      remarks,
    });

  const result: ExchangeItemRow[] = [];
  for (const item of items) {
    if (!isOthers(item)) {
      result.push(item);
      continue;
    }
    const pieces = item.quantity ?? 1;
    const n = BigInt(pieces);
    const perPiece = (total: bigint) => (2n * total + n) / (2n * n); // half-up
    const product = {
      productName: item.item_name,
      metal: item.metal ?? 'silver',
      description: item.description,
      // The catalogue keeps one piece; the exact totals are in the exchange details.
      weight: fromMilligrams(perPiece(toMilligrams(item.weight))),
      purchasePrice: fromPaise(perPiece(toPaise(item.amount))),
    };
    const detail = {
      pieces,
      grossWeight: item.weight,
      lessWeight: item.less_weight,
      netWeight: item.net_weight,
      touch: item.touch,
      purity: item.purity ?? null,
      pureWeight: fromPureUnits(pureFromGross(item.net_weight, item.touch)),
      rate: item.rate,
      value: item.amount,
      receivedDate: bill.invoiceDate,
    };

    const known = item.product_id ? existing.get(item.product_id) : undefined;
    if (!known) {
      const [created] = await tx
        .insert(products)
        .values({ ...product, category: OTHERS, stockUnit: 'piece', quantity: pieces })
        .returning({ id: products.id });
      await tx.insert(productExchangeDetails).values({ productId: created.id, invoiceId: bill.id, ...detail });
      await move(created.id, 'inward', pieces, item.weight, `Received in exchange - ${bill.invoiceNumber}`);
      result.push({ ...item, product_id: created.id });
      continue;
    }

    const id = known.detail.productId;
    existing.delete(id); // a second line with the same id is a new item
    const old = before.find((b) => b.product_id === id);
    if (!old || COMPARED.some((k) => (old[k] ?? null) !== (item[k] ?? null))) {
      const stock = known.stock + pieces - known.detail.pieces;
      if (stock < 0) throw exchangeSold(item.item_name);
      await tx.update(products).set({ ...product, quantity: stock, updatedAt: new Date() }).where(eq(products.id, id));
      if (pieces !== known.detail.pieces || toMilligrams(item.weight) !== toMilligrams(known.detail.grossWeight)) {
        await move(id, 'outward', known.detail.pieces, known.detail.grossWeight, `Exchange corrected - ${bill.invoiceNumber}`);
        await move(id, 'inward', pieces, item.weight, `Exchange corrected - ${bill.invoiceNumber}`);
      }
    }
    await tx.update(productExchangeDetails).set(detail).where(eq(productExchangeDetails.productId, id));
    result.push(item);
  }

  // Taken off the bill: out of stock again. The product row stays for its stock history, but without
  // exchange details it is no longer listed.
  for (const { detail, stock } of existing.values()) {
    if (stock < detail.pieces) {
      throw exchangeSold(before.find((b) => b.product_id === detail.productId)?.item_name ?? 'This item');
    }
    await tx
      .update(products)
      .set({ quantity: stock - detail.pieces, updatedAt: new Date() })
      .where(eq(products.id, detail.productId));
    await move(detail.productId, 'outward', detail.pieces, detail.grossWeight, `Removed from exchange - ${bill.invoiceNumber}`);
    await tx.delete(productExchangeDetails).where(eq(productExchangeDetails.productId, detail.productId));
  }
  return result;
}

const exchangeSold = (name: string) =>
  conflict('exchange_item_sold', `"${name}" received on this bill has already been sold from stock, so it cannot be reduced or removed`);

/** Product id -> how it was received, with the bill it came in on. */
export async function exchangeDetailsOf(db: DbOrTx, productIds: number[]) {
  const rows = await db
    .select({ detail: productExchangeDetails, invoiceNumber: invoices.invoiceNumber })
    .from(productExchangeDetails)
    .innerJoin(invoices, eq(invoices.id, productExchangeDetails.invoiceId))
    .where(inArray(productExchangeDetails.productId, productIds));
  return new Map(rows.map((r) => [r.detail.productId, { ...r.detail, invoiceNumber: r.invoiceNumber }]));
}
