import type { FastifyInstance } from "fastify";
import { describe, expect, it, vi } from "vitest";
import {
  cupOptionId,
  canOptionId,
  containerGroupId,
  sizeGroupId,
  largeSizeOptionId,
  regularSizeOptionId,
} from "@features/shared/sizePresentation";
import { resolvePresentedSizes } from "./orders.sizePresentation";
import type { NormalizedCreateOrderItemParams } from "./orders.types";

const latteFrio = "Q3sn4PGpRFcfmq8wW0QLG";
const tukafeLatte = "700f5RVhHWet0de8XIoBg";

function item(
  productId: string,
  variationId: string | null,
  size?: string,
): NormalizedCreateOrderItemParams {
  return {
    productId,
    variationId,
    quantity: 1,
    comment: null,
    clientItemId: null,
    redeemFreeUnits: 0,
    components: [],
    modifiers: size ? [{ modifierOptionId: size, quantity: 1 }] : [],
  };
}

function fixture(productId = latteFrio) {
  const entries = [
    { id: "cup", container: cupOptionId, size: regularSizeOptionId, priceCents: 6900 },
    { id: "can", container: canOptionId, size: regularSizeOptionId, priceCents: 7600 },
    {
      id: "large",
      container: cupOptionId,
      size: largeSizeOptionId,
      priceCents: productId === latteFrio ? 6900 : 8400,
    },
  ].map(({ id, container, size, priceCents }) => ({
    id,
    productId,
    priceCents,
    selections: [
      { variationGroupId: "coffee", variationOptionId: "tradicion" },
      { variationGroupId: containerGroupId, variationOptionId: container },
      { variationGroupId: sizeGroupId, variationOptionId: size },
    ],
  }));
  const findMany = vi.fn().mockResolvedValue(entries);
  const execute = vi
    .fn()
    .mockResolvedValueOnce({ rows: [{ rules: true, allowedOptions: true }] })
    .mockResolvedValueOnce({
      rows:
        productId === latteFrio
          ? [
              {
                productId,
                modifierId: "required-size-fee",
                modifierOptionId: "fee",
                priceCents: 1500,
                variationGroupId: sizeGroupId,
                variationOptionId: largeSizeOptionId,
              },
            ]
          : [],
    });
  return {
    fastify: {
      db: { query: { variationsDB: { findMany } }, execute },
    } as unknown as FastifyInstance,
    findMany,
  };
}

describe("checkout for presented sizes", () => {
  it("uses the actual Grande ID and removes the UI-only option in standalone sales", async () => {
    const { fastify } = fixture();
    const [result] = await resolvePresentedSizes(fastify, [
      item(latteFrio, "cup", largeSizeOptionId),
    ]);
    expect(result).toMatchObject({ variationId: "large", modifiers: [] });
  });

  it("keeps the actual Regular variant ID in a can and rejects Grande", async () => {
    const regularChoice = item(latteFrio, "can", regularSizeOptionId);
    await expect(resolvePresentedSizes(fixture().fastify, [regularChoice])).resolves.toEqual([
      { ...regularChoice, modifiers: [] },
    ]);
    await expect(
      resolvePresentedSizes(fixture().fastify, [item(latteFrio, "can", largeSizeOptionId)]),
    ).rejects.toMatchObject({ code: "orderItem.sizeUnavailableForContainer" });
  });

  it.each([latteFrio, tukafeLatte])("adds the $15 combo charge once for %s", async (productId) => {
    const combo = item("combo", null);
    combo.components.push({
      productId,
      variationId: "cup",
      slotId: "drink",
      slotOptionId: "option",
      modifiers: [{ modifierOptionId: largeSizeOptionId, quantity: 1 }],
    });
    const [result] = await resolvePresentedSizes(fixture(productId).fastify, [combo]);
    expect(result?.components[0]).toMatchObject({
      variationId: "large",
      modifiers: productId === latteFrio ? [{ modifierOptionId: "fee", quantity: 1 }] : [],
      sizeSurchargeCents: productId === latteFrio ? 0 : 1500,
    });
  });

  it("accepts existing carts with the canonical variant without transforming them", async () => {
    const { fastify, findMany } = fixture();
    const oldItem = {
      ...item(latteFrio, "large"),
      modifiers: [{ modifierOptionId: "fee", quantity: 1 }],
    };
    await expect(resolvePresentedSizes(fastify, [oldItem])).resolves.toEqual([oldItem]);
    expect(findMany).not.toHaveBeenCalled();
  });
});
