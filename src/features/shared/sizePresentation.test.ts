import { describe, expect, it } from "vitest";
import { configurationResponseSchema } from "@features/guest/products/configuration/configuration.schemas";
import type {
  GuestProductAvailability,
  GuestProductConfiguration,
  GuestProductConfigurationVariation,
} from "@features/guest/products/products.types";
import {
  canOptionId,
  containerGroupId,
  cupOptionId,
  largeSizeOptionId,
  latteCalienteId,
  presentConfigurationSizes,
  regularSizeOptionId,
  selectionForGroup,
  sizeGroupId,
} from "./sizePresentation";

const americanoFrio = "cY0rT1pShcLiyRpNcTkCC";
const latteFrio = "Q3sn4PGpRFcfmq8wW0QLG";
const available: GuestProductAvailability = {
  isAvailable: true,
  reason: "available",
  maxProducible: 20,
};
const soldOut: GuestProductAvailability = {
  isAvailable: false,
  reason: "sold_out",
  maxProducible: 0,
};
const variant = (
  id: string,
  container: string,
  size: string,
  priceCents: number,
  availability = available,
): GuestProductConfigurationVariation => ({
  id,
  sortOrder: 0,
  priceCents,
  customerDescription: null,
  availability,
  selections: [
    { variationGroupId: "coffee", variationOptionId: "tradicion" },
    { variationGroupId: containerGroupId, variationOptionId: container },
    { variationGroupId: sizeGroupId, variationOptionId: size },
  ],
});

function configuration({
  nested = false,
  stock = available,
  productId = latteFrio,
}: {
  nested?: boolean;
  stock?: GuestProductAvailability;
  productId?: string;
} = {}): GuestProductConfiguration {
  return {
    product: {
      id: productId,
      name: "Latte Frío",
      isFeatured: false,
      productType: "assembled",
      image: null,
      availability: available,
    },
    pricing: { basePriceCents: null, usesVariationPricing: true },
    variations: [
      variant("cup", cupOptionId, regularSizeOptionId, 6900),
      variant("can", canOptionId, regularSizeOptionId, 7600),
      variant("large", cupOptionId, largeSizeOptionId, nested ? 6900 : 8400, stock),
    ],
    steps: [
      {
        type: "variation",
        id: "coffee",
        name: "Tipo de Café",
        label: "Café",
        sortOrder: 0,
        required: true,
        minSelect: 1,
        maxSelect: 1,
        options: [],
      },
      {
        type: "variation",
        id: containerGroupId,
        name: "Envase",
        label: "¿Vaso o lata?",
        sortOrder: 1,
        required: true,
        minSelect: 1,
        maxSelect: 1,
        options: [cupOptionId, canOptionId].map((id) => ({
          id,
          name: id,
          customerDescription: null,
          image: null,
          sortOrder: 0,
        })),
      },
      {
        type: "variation",
        id: sizeGroupId,
        name: "Tamaño",
        label: "¿Hacemos tu bebida mas grande?",
        sortOrder: 2,
        required: true,
        minSelect: 1,
        maxSelect: 1,
        options: [regularSizeOptionId, largeSizeOptionId].map((id) => ({
          id,
          name: id === regularSizeOptionId ? "Regular" : "Grande",
          customerDescription: null,
          image: null,
          sortOrder: id === regularSizeOptionId ? 0 : 1,
        })),
      },
      ...(nested
        ? [
            {
              type: "modifier" as const,
              id: "published-size-fee",
              name: "Suplemento",
              label: "Cambio a Grande",
              sortOrder: 3,
              required: true,
              minSelect: 1,
              maxSelect: 1,
              multiSelect: false,
              visibleWhen: [
                { variationGroupId: sizeGroupId, variationOptionId: largeSizeOptionId },
              ],
              options: [
                {
                  id: "fee",
                  name: "Grande",
                  priceCents: 1500,
                  isDefault: true,
                  sortOrder: 0,
                  availability: available,
                },
              ],
            },
          ]
        : []),
    ],
    compoundComponents: [],
    compoundSlots: [],
  };
}

function visibleSizes(result: GuestProductConfiguration, base: GuestProductConfigurationVariation) {
  return result.steps
    .filter((step) => step.type === "modifier")
    .filter((step) =>
      step.visibleWhen.some(
        (condition) =>
          selectionForGroup(base.selections, condition.variationGroupId) ===
          condition.variationOptionId,
      ),
    );
}

describe("conditional drink size presentation", () => {
  it.each([false, true])("only offers Grande with vaso (nested = %s)", (nested) => {
    const result = presentConfigurationSizes(configuration({ nested }), nested);
    expect(result.steps.find((step) => step.id === containerGroupId)?.type).toBe("variation");
    expect(result.steps.some((step) => step.id === "published-size-fee")).toBe(false);
    expect(result.variations.map((variation) => variation.id)).toEqual(["cup", "can"]);
    const [cup, can] = result.variations;
    expect(
      visibleSizes(result, cup!)[0]?.options.map((option) => [option.name, option.priceCents]),
    ).toEqual([
      ["Regular", 0],
      ["Grande", 1500],
    ]);
    expect(
      visibleSizes(result, can!)[0]?.options.map((option) => [option.name, option.priceCents]),
    ).toEqual([["Regular", 0]]);
  });

  it("presents the Americano Frío price difference only after choosing a cup", () => {
    const result = configurationResponseSchema.parse(
      presentConfigurationSizes(configuration({ productId: americanoFrio }), false),
    );
    const [cup, can] = result.variations;
    expect(result.steps.find((step) => step.id === containerGroupId)?.type).toBe("variation");
    expect(
      visibleSizes(result, cup!)[0]?.options.map(({ id, priceCents }) => [id, priceCents]),
    ).toEqual([
      [regularSizeOptionId, 0],
      [largeSizeOptionId, 1500],
    ]);
    expect(visibleSizes(result, can!)[0]?.options.map(({ id }) => id)).toEqual([
      regularSizeOptionId,
    ]);
  });

  it("presents the Grande option as sold out when no Grande variation is available", () => {
    const result = presentConfigurationSizes(configuration({ stock: soldOut }), false);
    expect(visibleSizes(result, result.variations[0]!)[0]?.options[1]?.availability).toEqual(
      soldOut,
    );
  });

  it("keeps the native Tamaño step and serializes a sold-out Grande on other drinks", () => {
    const original = configuration({ productId: "americano", stock: soldOut });
    const result = configurationResponseSchema.parse(presentConfigurationSizes(original, false));
    const size = result.steps.find((step) => step.id === sizeGroupId);
    expect(size?.type).toBe("variation");
    expect(size?.options.map((option) => [option.name, option.availability?.isAvailable])).toEqual([
      ["Regular", true],
      ["Grande", false],
    ]);
    expect(result.variations).toEqual(original.variations);
  });

  it("keeps hot latte native by itself and exposes a single paid size step in a combo", () => {
    const original = configuration({ productId: latteCalienteId });
    original.steps = original.steps.filter((step) => step.id !== containerGroupId);
    original.variations = original.variations
      .filter((variant) => variant.id !== "can")
      .map((variant) => ({
        ...variant,
        selections: variant.selections.filter(
          (selection) => selection.variationGroupId !== containerGroupId,
        ),
      }));

    const standalone = presentConfigurationSizes(original, false);
    expect(standalone.steps.find((step) => step.id === sizeGroupId)?.type).toBe("variation");
    expect(standalone.variations.map((variant) => variant.priceCents)).toEqual([6900, 8400]);

    const combo = presentConfigurationSizes(original, true);
    expect(combo.variations.map((variant) => variant.id)).toEqual(["cup"]);
    expect(combo.steps.find((step) => step.id === sizeGroupId)).toMatchObject({
      type: "modifier",
      visibleWhen: [],
      options: [
        { id: regularSizeOptionId, priceCents: 0 },
        { id: largeSizeOptionId, priceCents: 1500 },
      ],
    });
  });

  it("offers Grande on a native size step if a matching variant has stock", () => {
    const original = configuration({ productId: "americano" });
    const result = configurationResponseSchema.parse(presentConfigurationSizes(original, false));
    expect(result.steps.find((step) => step.id === sizeGroupId)?.options[1]?.availability).toEqual(
      available,
    );
  });
});
