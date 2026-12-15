import { describe, expect, it } from "vitest";
import {
  includedModifiersForSelections,
  priceWithIncludedModifiers,
} from "./includedVariationModifiers";

const sizeCharge = {
  modifierId: "size-charge",
  modifierOptionId: "plus-15",
  priceCents: 1500,
  variationGroupId: "size",
  variationOptionId: "large",
};

describe("included variation modifiers", () => {
  it("shows the size charge only on the matching standalone variation", () => {
    expect(
      priceWithIncludedModifiers(
        6900,
        [sizeCharge],
        [{ variationGroupId: "size", variationOptionId: "regular" }],
      ),
    ).toBe(6900);
    expect(priceWithIncludedModifiers(6900, [sizeCharge], [sizeCharge])).toBe(8400);
  });

  it("includes one option when multiple rules match the same variation", () => {
    const secondRule = {
      ...sizeCharge,
      variationGroupId: "package",
      variationOptionId: "cup",
    };
    const rules = [sizeCharge, secondRule];
    expect(includedModifiersForSelections(rules, rules)).toHaveLength(1);
    expect(priceWithIncludedModifiers(6900, rules, rules)).toBe(8400);
  });
});
