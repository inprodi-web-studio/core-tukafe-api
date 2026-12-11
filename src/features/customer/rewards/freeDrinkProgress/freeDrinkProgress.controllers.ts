import { env } from "@core/config/env.config";
import { customerOrderPromotionStatesDB } from "@core/db/schemas";
import { getFreeDrinkProgress as resolveFreeDrinkProgress } from "@features/shared/orders/orders.promotions";
import { eq } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";

export async function getFreeDrinkProgress(request: FastifyRequest, reply: FastifyReply) {
  const customerId = request.customerAuth.customer.id;

  const state = await request.server.db.query.customerOrderPromotionStatesDB.findFirst({
    where: eq(customerOrderPromotionStatesDB.customerId, customerId),
    columns: {
      progressCount: true,
      usesFivePaidCycle: true,
      candidateProductIds: true,
      legacyFreeDrinkGrantedAt: true,
      legacyFreeDrinkRedeemedAt: true,
    },
  });

  return reply.status(200).send(resolveFreeDrinkProgress(state, env.FREE_DRINK_FIVE_PAID_ENABLED));
}
