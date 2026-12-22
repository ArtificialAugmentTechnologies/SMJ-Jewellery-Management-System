import { and, eq, gt, inArray, sql } from 'drizzle-orm';
import type { Tx } from '../config/db.js';
import { productPieces, products, stockMovements } from '../models/schema.js';
import { AppError, badRequest, conflict, notFound } from '../utils/errors.js';
import { fromMilligrams, toMilligrams } from '../utils/money.js';

type MovementType = 'inward' | 'outward' | 'sold' | 'returned';
type ReferenceType = 'stock_inward' | 'distribution' | 'invoice' | 'adjustment' | 'scan';

export interface MovementInput {
  productId: number;
  movementType: MovementType;
  quantity: number;
  weight: string;
  unitPrice?: string | null;
  supplierDetails?: string | null;
  fromPartyId?: number | null;
  toPartyId?: number | null;
  referenceType?: ReferenceType | null;
  referenceId?: number | null;
  movementDate?: Date;
  createdBy: number;
  remarks?: string | null;
  barcode?: string | null;
}

export async function recordMovement(tx: Tx, m: MovementInput) {
  const [row] = await tx
    .insert(stockMovements)
    .values({
      productId: m.productId,
      movementType: m.movementType,
      quantity: m.quantity,
      weight: m.weight,
      unitPrice: m.unitPrice ?? null,
      supplierDetails: m.supplierDetails ?? null,
      fromPartyId: m.fromPartyId ?? null,
      toPartyId: m.toPartyId ?? null,
      referenceType: m.referenceType ?? null,
      referenceId: m.referenceId ?? null,
      movementDate: m.movementDate ?? new Date(),
      createdBy: m.createdBy,
      remarks: m.remarks ?? null,
      barcode: m.barcode ?? null,
    })
    .returning();
  return row;
}

/** What took a piece out (or brings it back): a bill, a distribution or a scan at the counter. */
export interface PieceRef {
  type: 'invoice' | 'distribution' | 'scan';
  id?: number | null;
}

/**
 * Marks `quantity` pieces of a product as out, before its quantity goes down (the trigger then has
 * nothing left to do). The scanned pieces go first; the rest are pieces this same bill had before
 * (a bill being edited), then the newest. Products sold by weight have no pieces: nothing happens.
 */
async function takePieces(tx: Tx, productId: number, quantity: number, ref: PieceRef, barcodes: string[] = []) {
  // Locks the product, so two bills can't pick the same pieces.
  await tx.execute(sql`SELECT id FROM products WHERE id = ${productId} FOR UPDATE`);
  const codes = [...new Set(barcodes)];
  if (codes.length > quantity) {
    throw badRequest('too_many_pieces', `${codes.length} pieces were scanned for a quantity of ${quantity}`, { scanned: codes.length, quantity });
  }
  const refId = ref.id ?? null;
  if (codes.length) {
    const taken = await tx
      .update(productPieces)
      .set({ status: 'out', outReferenceType: ref.type, outReferenceId: refId, outAt: new Date() })
      .where(and(eq(productPieces.productId, productId), inArray(productPieces.barcode, codes), eq(productPieces.status, 'in_stock')))
      .returning({ barcode: productPieces.barcode });
    const missing = codes.filter((c) => !taken.some((t) => t.barcode === c));
    if (missing.length) {
      throw conflict('piece_not_in_stock', `Piece ${missing.join(', ')} is not in stock for this product`, { productId, barcodes: missing });
    }
  }
  const rest = quantity - codes.length;
  if (rest > 0) {
    await tx.execute(sql`
      UPDATE product_pieces SET status = 'out', out_reference_type = ${ref.type}, out_reference_id = ${refId}::int, out_at = now()
       WHERE id IN (SELECT id FROM product_pieces
                     WHERE product_id = ${productId} AND status = 'in_stock'
                     ORDER BY (out_reference_type IS NOT DISTINCT FROM ${ref.type}::text
                               AND out_reference_id IS NOT DISTINCT FROM ${refId}::int) DESC, id DESC
                     LIMIT ${rest})`);
  }
}

/**
 * Brings back the pieces that `ref` took out (a bill edited, pieces returned), newest out first, before
 * the quantity goes up, so their printed labels are valid again. Any more pieces get new codes (trigger).
 */
async function restorePieces(tx: Tx, productId: number, quantity: number, ref: PieceRef) {
  await tx.execute(sql`SELECT id FROM products WHERE id = ${productId} FOR UPDATE`);
  await tx.execute(sql`
    UPDATE product_pieces SET status = 'in_stock', out_at = NULL
     WHERE id IN (SELECT id FROM product_pieces
                   WHERE product_id = ${productId} AND status = 'out'
                     AND out_reference_type = ${ref.type} AND out_reference_id IS NOT DISTINCT FROM ${ref.id ?? null}::int
                   ORDER BY out_at DESC NULLS LAST, id DESC
                   LIMIT ${quantity})`);
}

/**
 * Atomically removes stock: `quantity` pieces for a piece product, or `grams` for a product sold by
 * weight (stock_unit = 'gram'). The conditional UPDATE guarantees stock never goes negative even under
 * concurrent billing (the row lock serialises competing transactions). `pieces` says which pieces go
 * out and why; without it the newest pieces go.
 */
export async function decrementStock(
  tx: Tx,
  productId: number,
  quantity: number,
  grams = '0',
  pieces?: { ref: PieceRef; barcodes?: string[] },
) {
  if (pieces && quantity > 0) await takePieces(tx, productId, quantity, pieces.ref, pieces.barcodes);
  const [updated] = await tx
    .update(products)
    .set({
      quantity: sql`CASE WHEN ${products.stockUnit} = 'gram' THEN ${products.quantity} ELSE ${products.quantity} - ${quantity} END`,
      stockWeight: sql`CASE WHEN ${products.stockUnit} = 'gram' THEN ${products.stockWeight} - ${grams}::numeric ELSE ${products.stockWeight} END`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(products.id, productId),
        sql`CASE WHEN ${products.stockUnit} = 'gram' THEN ${products.stockWeight} >= ${grams}::numeric ELSE ${products.quantity} >= ${quantity} END`,
      ),
    )
    .returning();
  if (updated) return updated;
  const [existing] = await tx.select().from(products).where(eq(products.id, productId));
  if (!existing) throw notFound('Product');
  const byWeight = existing.stockUnit === 'gram';
  const available = byWeight ? `${existing.stockWeight} g` : String(existing.quantity);
  const requested = byWeight ? `${grams} g` : String(quantity);
  throw conflict(
    'insufficient_stock',
    `Insufficient stock for "${existing.productName}": available ${available}, requested ${requested}`,
    { productId, available, requested },
  );
}

/**
 * One scan of a product's barcode: one piece out of stock, with its log entry (run it in a transaction so
 * both are saved or neither). The conditional UPDATE is the check, so two scans can't both take the last piece.
 */
export async function scanOut(tx: Tx, barcode: string, userId: number) {
  // A piece's own label: that exact piece goes out.
  const [piece] = await tx.select().from(productPieces).where(eq(productPieces.barcode, barcode));
  if (piece) {
    const [owner] = await tx.select().from(products).where(eq(products.id, piece.productId));
    if (piece.status !== 'in_stock') {
      throw conflict('piece_not_in_stock', `This piece of "${owner.productName}" is already out (sold or scanned)`, {
        barcode,
        productId: owner.id,
        productName: owner.productName,
      });
    }
    const product = await decrementStock(tx, piece.productId, 1, '0', { ref: { type: 'scan' }, barcodes: [barcode] });
    const movement = await recordMovement(tx, {
      productId: product.id,
      movementType: 'sold',
      quantity: 1,
      weight: product.weight,
      referenceType: 'scan',
      createdBy: userId,
      remarks: 'Barcode scan',
      barcode,
    });
    return { product, movement };
  }

  const [product] = await tx
    .update(products)
    .set({ quantity: sql`${products.quantity} - 1`, updatedAt: new Date() })
    .where(and(eq(products.barcode, barcode), eq(products.stockUnit, 'piece'), gt(products.quantity, 0)))
    .returning();
  if (!product) {
    const [existing] = await tx.select().from(products).where(eq(products.barcode, barcode));
    if (!existing) throw new AppError(404, 'unknown_barcode', `No product has the barcode ${barcode}`, { barcode });
    const details = { barcode, productId: existing.id, productName: existing.productName };
    // One scan can't tell how many grams were taken.
    if (existing.stockUnit === 'gram') {
      throw conflict('scan_sold_by_weight', `"${existing.productName}" is sold by weight: enter the grams on a bill`, details);
    }
    throw conflict('out_of_stock', `"${existing.productName}" is out of stock`, details);
  }
  const movement = await recordMovement(tx, {
    productId: product.id,
    movementType: 'sold',
    quantity: 1,
    weight: product.weight,
    referenceType: 'scan',
    createdBy: userId,
    remarks: 'Barcode scan',
    barcode,
  });
  return { product, movement };
}

/**
 * Puts stock back: `quantity` pieces, or `grams` for a product sold by weight. `restore` = the bill or
 * distribution the pieces went out on: those same pieces (and barcodes) come back.
 */
export async function incrementStock(tx: Tx, productId: number, quantity: number, grams = '0', restore?: PieceRef) {
  if (restore && quantity > 0) await restorePieces(tx, productId, quantity, restore);
  const [updated] = await tx
    .update(products)
    .set({
      quantity: sql`CASE WHEN ${products.stockUnit} = 'gram' THEN ${products.quantity} ELSE ${products.quantity} + ${quantity} END`,
      stockWeight: sql`CASE WHEN ${products.stockUnit} = 'gram' THEN ${products.stockWeight} + ${grams}::numeric ELSE ${products.stockWeight} END`,
      updatedAt: new Date(),
    })
    .where(eq(products.id, productId))
    .returning();
  if (!updated) throw notFound('Product');
  return updated;
}

/** weight (per piece) x quantity, as a NUMERIC string with 3 decimals. */
export function totalWeight(weightPerPiece: string, quantity: number) {
  return fromMilligrams(toMilligrams(weightPerPiece) * BigInt(quantity));
}
