import type { Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../config/db.js';
import { parseBody, v } from '../middleware/validate.js';
import { storeSettings } from '../models/schema.js';

const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

const storeSchema = z.object({
  name: z.string().trim().min(1, 'Enter the shop name').max(120),
  address: v.optionalText(300),
  phone: v.optionalText(20),
  email: v.optionalEmail,
  gstin: z
    .string()
    .trim()
    .toUpperCase()
    .refine((s) => s === '' || GSTIN_RE.test(s), 'Enter a valid 15-character GSTIN')
    .transform((s) => s || null)
    .optional()
    .nullable(),
});

const publicFields = {
  name: storeSettings.name,
  address: storeSettings.address,
  phone: storeSettings.phone,
  email: storeSettings.email,
  gstin: storeSettings.gstin,
  updatedAt: storeSettings.updatedAt,
};

/** Shop details printed on bills. `data` is null until they are saved once (the app then uses its defaults). */
export async function getStore(_req: Request, res: Response) {
  const [row] = await getDb().select(publicFields).from(storeSettings).where(eq(storeSettings.id, 1));
  res.json({ data: row ?? null });
}

/** Saves the shop details (admin). */
export async function updateStore(req: Request, res: Response) {
  const body = parseBody(storeSchema, req);
  const values = {
    name: body.name,
    address: body.address ?? null,
    phone: body.phone ?? null,
    email: body.email ?? null,
    gstin: body.gstin ?? null,
    updatedBy: req.user!.id,
    updatedAt: new Date(),
  };
  const [row] = await getDb()
    .insert(storeSettings)
    .values({ id: 1, ...values })
    .onConflictDoUpdate({ target: storeSettings.id, set: values })
    .returning(publicFields);
  res.json({ data: row });
}
