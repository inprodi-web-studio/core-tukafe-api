import type { z } from "zod";
import { orderPromotionProgressSchema } from "@features/shared/orders/orders.schemas";

export const freeDrinkProgressResponseSchema = orderPromotionProgressSchema;

export type FreeDrinkProgressResponse = z.infer<typeof freeDrinkProgressResponseSchema>;
