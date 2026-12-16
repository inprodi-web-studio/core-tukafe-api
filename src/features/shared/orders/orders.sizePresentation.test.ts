import type { FastifyInstance } from "fastify";
import { describe, expect, it, vi } from "vitest";
import {
  cupOptionId,
  canOptionId,
  containerGroupId,
  sizeGroupId,
  largeSizeOptionId,
  latteCalienteId,
  regularSizeOptionId,
} from "@features/shared/sizePresentation";
import { resolvePresentedSizes } from "./orders.sizePresentation";
import type { NormalizedCreateOrderItemParams } from "./orders.types";

const americanoFrio = "cY0rT1pShcLiyRpNcTkCC";
const latteFrio = "Q3sn4PGpRFcfmq8wW0QLG";
const oldColdFee = "EuH8YFVNDWMqnyHnR2SS0";
const oldHotFee = "QPja3IZGTmD1y2guBQLQV";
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

function fixture(productId = latteFrio, legacyFee = productId === latteFrio) {
  const feeId = productId === latteCalienteId ? oldHotFee : oldColdFee;
  const entries = [
    { id: "cup", container: cupOptionId, size: regularSizeOptionId, priceCents: 6900 },
    { id: "can", container: canOptionId, size: regularSizeOptionId, priceCents: 7600 },
    {
      id: "large",
      container: cupOptionId,
      size: largeSizeOptionId,
      priceCents: legacyFee ? 6900 : 8400,
    },
  ]
    .filter((entry) => productId !== latteCalienteId || entry.container !== canOptionId)
    .map(({ id, container, size, priceCents }) => ({
      id,
      productId,
      priceCents,
      selections: [
        { variationGroupId: "coffee", variationOptionId: "tradicion" },
        ...(productId === latteCalienteId
          ? []
          : [{ variationGroupId: containerGroupId, variationOptionId: container }]),
        { variationGroupId: sizeGroupId, variationOptionId: size },
      ],
    }));
  const findMany = vi.fn().mockResolvedValue(entries);
  const execute = vi
    .fn()
    .mockResolvedValueOnce({ rows: [{ rules: true, allowedOptions: true }] })
    .mockResolvedValueOnce({
      rows: legacyFee
        ? [
            {
              productId,
              modifierId: "required-size-fee",
              modifierOptionId: feeId,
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

  it("resolves Americano Frío to its stored Grande variant only with a cup", async () => {
    const { fastify } = fixture(americanoFrio);
    const [large] = await resolvePresentedSizes(fastify, [
      item(americanoFrio, "cup", largeSizeOptionId),
    ]);
    expect(large).toMatchObject({ variationId: "large", modifiers: [] });
    await expect(
      resolvePresentedSizes(fixture(americanoFrio).fastify, [
        item(americanoFrio, "can", largeSizeOptionId),
      ]),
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
      modifiers: productId === latteFrio ? [{ modifierOptionId: oldColdFee, quantity: 1 }] : [],
      sizeSurchargeCents: productId === latteFrio ? 0 : 1500,
    });
  });

  it.each([
    [latteFrio, oldColdFee, false],
    [latteFrio, oldColdFee, true],
    [latteCalienteId, oldHotFee, false],
    [latteCalienteId, oldHotFee, true],
  ])(
    "preserves the combo price across the transition for %s (option %s, legacy = %s)",
    async (productId, oldFee, legacy) => {
      for (const shape of ["current", "cached"]) {
        const combo = item("combo", null);
        combo.components.push({
          productId,
          variationId: shape === "current" ? "cup" : "large",
          slotId: "drink",
          slotOptionId: "option",
          modifiers: [
            { modifierOptionId: shape === "current" ? largeSizeOptionId : oldFee, quantity: 1 },
          ],
        });
        const [result] = await resolvePresentedSizes(fixture(productId, legacy).fastify, [combo]);
        expect(result?.components[0]).toMatchObject({
          variationId: "large",
          modifiers: legacy ? [{ modifierOptionId: oldFee, quantity: 1 }] : [],
          sizeSurchargeCents: legacy ? 0 : 1500,
        });
      }
    },
  );

  it("discards the old fee from a Grande cart after updating the native price", async () => {
    const oldItem = {
      ...item(latteFrio, "large"),
      modifiers: [{ modifierOptionId: oldColdFee, quantity: 1 }],
    };
    await expect(
      resolvePresentedSizes(fixture(latteFrio, false).fastify, [oldItem]),
    ).resolves.toEqual([{ ...oldItem, modifiers: [] }]);
  });

  it("accepts existing carts with the canonical variant without transforming them", async () => {
    const { fastify } = fixture();
    const oldItem = {
      ...item(latteFrio, "large"),
      modifiers: [{ modifierOptionId: oldColdFee, quantity: 1 }],
    };
    await expect(resolvePresentedSizes(fastify, [oldItem])).resolves.toEqual([oldItem]);
  });
});
