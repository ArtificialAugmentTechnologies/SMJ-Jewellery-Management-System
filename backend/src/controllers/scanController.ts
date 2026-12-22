import type { Request, Response } from 'express';
import { z } from 'zod';
import { getDb } from '../config/db.js';
import { parseBody, v } from '../middleware/validate.js';
import { scanOut } from '../services/stockService.js';

const scanSchema = z.object({ barcode: v.barcode });

/** A barcode was scanned: one piece of that product leaves stock (for stock going out without a bill). */
export async function scan(req: Request, res: Response) {
  const { barcode } = parseBody(scanSchema, req);
  const { product, movement } = await getDb().transaction((tx) => scanOut(tx, barcode, req.user!.id));
  res.status(201).json({
    data: {
      product: {
        id: product.id,
        productName: product.productName,
        barcode: product.barcode,
        category: product.category,
        metal: product.metal,
        weight: product.weight,
        quantity: product.quantity,
      },
      movementId: movement.id,
      scannedAt: movement.movementDate,
    },
  });
}
