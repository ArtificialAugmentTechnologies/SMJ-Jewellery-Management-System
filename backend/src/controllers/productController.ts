import type { Request, Response } from 'express';
import { and, asc, desc, eq, gte, ilike, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../config/db.js';
import { parseBody, parseId, parseQuery, v } from '../middleware/validate.js';
import { ALL_CATEGORIES, CATEGORIES, METALS, OTHERS, STOCK_UNITS, productPieces, products, stockMovements, users, wholesaleParties } from '../models/schema.js';
import { exchangeDetailsOf } from '../services/othersService.js';
import { conflict, notFound } from '../utils/errors.js';

const listSchema = z.object({
  search: z.string().trim().max(100).optional(),
  category: z.enum(ALL_CATEGORIES).optional(),
  barcode: v.barcode.optional(),
  in_stock: z.enum(['true', 'false']).optional(),
  /** Only products created at or after this moment (the client sends its own local midnight). */
  added_from: z.string().datetime({ offset: true }).optional(),
  /** name (default): by category and name; newest: the latest added first. */
  sort: z.enum(['name', 'newest', 'oldest']).optional(),
  ...v.pagination,
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

/** Products are created with zero stock; stock is only added through Stock Inward (audited). */
const createSchema = z.object({
  product_name: v.name,
  category: z.enum(CATEGORIES),
  metal: z.enum(METALS).default('gold'),
  description: v.optionalText(1000),
  weight: v.decimal(3, { max: 100_000 }),
  purchase_price: v.decimal(2, { max: 100_000_000 }).default('0'),
  /** piece = counted in pieces; gram = sold by weight (stock kept in grams, price per gram). */
  stock_unit: z.enum(STOCK_UNITS).default('piece'),
});

// Explicit (no defaults) so a partial update never resets omitted fields.
const updateSchema = z.object({
  product_name: v.name.optional(),
  category: z.enum(ALL_CATEGORIES).optional(),
  metal: z.enum(METALS).optional(),
  description: v.optionalText(1000),
  weight: v.decimal(3, { max: 100_000 }).optional(),
  purchase_price: v.decimal(2, { max: 100_000_000 }).optional(),
  stock_unit: z.enum(STOCK_UNITS).optional(),
});

export async function listProducts(req: Request, res: Response) {
  const q = parseQuery(listSchema, req);
  // A piece's own label (SMJP...) finds the product it belongs to; the reply says which piece it was.
  const [piece] = q.barcode
    ? await getDb()
        .select({ barcode: productPieces.barcode, status: productPieces.status, productId: productPieces.productId })
        .from(productPieces)
        .where(eq(productPieces.barcode, q.barcode))
    : [];
  const conditions = [
    // A label scanned (or part of a code typed) into the search box finds its product.
    q.search
      ? or(
          ilike(products.productName, `%${q.search}%`),
          ilike(products.description, `%${q.search}%`),
          ilike(products.barcode, `%${q.search}%`),
          sql`EXISTS (SELECT 1 FROM product_pieces pp WHERE pp.product_id = ${products.id} AND pp.barcode = ${q.search.toUpperCase()})`,
        )
      : undefined,
    q.added_from ? gte(products.createdAt, new Date(q.added_from)) : undefined,
    q.barcode ? (piece ? eq(products.id, piece.productId) : eq(products.barcode, q.barcode)) : undefined,
    q.category ? eq(products.category, q.category) : undefined,
    q.in_stock === 'true'
      ? sql`CASE WHEN ${products.stockUnit} = 'gram' THEN ${products.stockWeight} > 0 ELSE ${products.quantity} > 0 END`
      : undefined,
  ].filter(Boolean);
  const rows = await getDb()
    .select()
    .from(products)
    .where(conditions.length ? and(...conditions) : undefined)
    // Items received in exchange: the latest first.
    .orderBy(
      ...(q.sort === 'oldest'
        ? [asc(products.id)]
        : q.category === OTHERS || q.sort === 'newest'
          ? [desc(products.id)]
          : [asc(products.category), asc(products.productName)]),
    )
    .limit(q.limit)
    .offset(q.offset);
  // "Others" products carry how they were received. One taken off its bill again has no details: not listed.
  const ids = rows.filter((r) => r.category === OTHERS).map((r) => r.id);
  const details = ids.length ? await exchangeDetailsOf(getDb(), ids) : null;
  res.json({
    data: rows
      .flatMap((r) => (r.category !== OTHERS ? [r] : details?.has(r.id) ? [{ ...r, exchange: details.get(r.id) }] : []))
      .map((r) => (piece ? { ...r, scannedPiece: { barcode: piece.barcode, status: piece.status } } : r)),
  });
}

/**
 * Deletes a product (admin), with its stock inward records and piece barcodes. Only a product that was
 * never sold, issued, scanned out or billed: one with history is kept so bills and stock reports stay right.
 */
export async function deleteProduct(req: Request, res: Response) {
  const id = parseId(req);
  await getDb().transaction(async (tx) => {
    const locked = await tx.execute<{ product_name: string; category: string }>(
      sql`SELECT product_name, category FROM products WHERE id = ${id} FOR UPDATE`,
    );
    const product = locked.rows[0];
    if (!product) throw notFound('Product');
    if (product.category === OTHERS) {
      throw conflict('others_category_locked', 'An item received in an exchange is removed by taking it off its bill');
    }
    const used = await tx.execute<{ n: number }>(sql`
      SELECT (SELECT count(*) FROM invoice_items WHERE product_id = ${id})
           + (SELECT count(*) FROM wholesale_distribution_items WHERE product_id = ${id})
           + (SELECT count(*) FROM stock_movements WHERE product_id = ${id} AND reference_type IS DISTINCT FROM 'stock_inward') AS n`);
    if (Number(used.rows[0].n) > 0) {
      throw conflict(
        'product_in_use',
        `"${product.product_name}" has bills or stock history, so it cannot be deleted; its history is kept for the records`,
        { productName: product.product_name },
      );
    }
    await tx.delete(stockMovements).where(eq(stockMovements.productId, id));
    await tx.delete(products).where(eq(products.id, id));
  });
  res.json({ data: { id, deleted: true } });
}

const piecesSchema = z.object({
  /** in_stock (default): pieces on the shelf; out: sold / issued; all: both. */
  status: z.enum(['in_stock', 'out', 'all']).default('in_stock'),
});

/** A product's pieces with their own barcodes, oldest first (so "pieces 10 to 20" stays put). */
export async function listPieces(req: Request, res: Response) {
  const id = parseId(req);
  const q = parseQuery(piecesSchema, req);
  const db = getDb();
  const [product] = await db.select({ id: products.id }).from(products).where(eq(products.id, id));
  if (!product) throw notFound('Product');
  const rows = await db
    .select({
      id: productPieces.id,
      barcode: productPieces.barcode,
      status: productPieces.status,
      createdAt: productPieces.createdAt,
      outAt: productPieces.outAt,
    })
    .from(productPieces)
    .where(and(eq(productPieces.productId, id), q.status === 'all' ? undefined : eq(productPieces.status, q.status)))
    .orderBy(asc(productPieces.id));
  res.json({ data: rows });
}

export async function getProduct(req: Request, res: Response) {
  const id = parseId(req);
  const db = getDb();
  const [product] = await db.select().from(products).where(eq(products.id, id));
  if (!product) throw notFound('Product');
  const movements = await db
    .select({
      id: stockMovements.id,
      movementType: stockMovements.movementType,
      quantity: stockMovements.quantity,
      weight: stockMovements.weight,
      movementDate: stockMovements.movementDate,
      referenceType: stockMovements.referenceType,
      referenceId: stockMovements.referenceId,
      remarks: stockMovements.remarks,
      partyName: wholesaleParties.name,
      createdByName: users.name,
    })
    .from(stockMovements)
    .leftJoin(wholesaleParties, sql`${wholesaleParties.id} = COALESCE(${stockMovements.toPartyId}, ${stockMovements.fromPartyId})`)
    .leftJoin(users, eq(users.id, stockMovements.createdBy))
    .where(eq(stockMovements.productId, id))
    .orderBy(desc(stockMovements.movementDate), desc(stockMovements.id))
    .limit(200);
  const exchange = product.category === OTHERS ? ((await exchangeDetailsOf(db, [id])).get(id) ?? null) : undefined;
  res.json({ data: { ...product, exchange, movements } });
}

export async function createProduct(req: Request, res: Response) {
  const body = parseBody(createSchema, req);
  const [row] = await getDb()
    .insert(products)
    .values({
      productName: body.product_name,
      category: body.category,
      metal: body.metal,
      description: body.description ?? null,
      weight: body.weight,
      purchasePrice: body.purchase_price,
      quantity: 0,
      stockUnit: body.stock_unit,
    })
    .returning();
  res.status(201).json({ data: row });
}

export async function updateProduct(req: Request, res: Response) {
  const id = parseId(req);
  const body = parseBody(updateSchema, req);
  if (body.stock_unit !== undefined || body.category !== undefined) {
    const [current] = await getDb().select().from(products).where(eq(products.id, id));
    if (!current) throw notFound('Product');
    // "Others" marks products received in an exchange: it is not given or taken away by hand.
    if (body.category !== undefined && (body.category === OTHERS) !== (current.category === OTHERS)) {
      throw conflict('others_category_locked', 'The Others category is only for items received in an exchange');
    }
    // Switching between pieces and grams is only allowed while the product has no stock.
    if (body.stock_unit !== undefined && current.stockUnit !== body.stock_unit && (current.quantity > 0 || Number(current.stockWeight) > 0)) {
      throw conflict('stock_unit_locked', 'Sell or move out the stock before switching between pieces and grams');
    }
  }
  const [row] = await getDb()
    .update(products)
    .set({
      ...(body.product_name !== undefined && { productName: body.product_name }),
      ...(body.category !== undefined && { category: body.category }),
      ...(body.metal !== undefined && { metal: body.metal }),
      ...(body.description !== undefined && { description: body.description }),
      ...(body.weight !== undefined && { weight: body.weight }),
      ...(body.purchase_price !== undefined && { purchasePrice: body.purchase_price }),
      ...(body.stock_unit !== undefined && { stockUnit: body.stock_unit }),
      updatedAt: new Date(),
    })
    .where(eq(products.id, id))
    .returning();
  if (!row) throw notFound('Product');
  res.json({ data: row });
}
