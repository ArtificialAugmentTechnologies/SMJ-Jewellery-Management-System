import { and, eq, sql } from 'drizzle-orm';
import type { Tx } from '../config/db.js';
import { products, stockMovements } from '../models/schema.js';
import { conflict, notFound } from '../utils/errors.js';
import { fromMilligrams, toMilligrams } from '../utils/money.js';

type MovementType = 'inward' | 'outward' | 'sold' | 'returned';
type ReferenceType = 'stock_inward' | 'distribution' | 'invoice' | 'adjustment';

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
    })
    .returning();
  return row;
}

/**
 * Atomically removes stock: `quantity` pieces for a piece product, or `grams` for a product sold by
 * weight (stock_unit = 'gram'). The conditional UPDATE guarantees stock never goes negative even under
 * concurrent billing (the row lock serialises competing transactions).
 */
export async function decrementStock(tx: Tx, productId: number, quantity: number, grams = '0') {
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

/** Puts stock back: `quantity` pieces, or `grams` for a product sold by weight. */
export async function incrementStock(tx: Tx, productId: number, quantity: number, grams = '0') {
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
