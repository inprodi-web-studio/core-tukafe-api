import { validation } from "@core/utils";
import {
  includedModifiersForSelections,
  loadIncludedVariationModifiers,
  priceWithIncludedModifiers,
} from "@features/shared/includedVariationModifiers";
import {
  containerGroupId,
  cupOptionId,
  largeSizeOptionId,
  regularSizeOptionId,
  selectionForGroup,
  sizeGroupId,
  sizePresentationProductIds,
  variantKeyWithoutSize,
} from "@features/shared/sizePresentation";
import type { FastifyInstance } from "fastify";
import type {
  NormalizedCreateOrderItemCompoundComponentParams,
  NormalizedCreateOrderItemModifierParams,
  NormalizedCreateOrderItemParams,
} from "./orders.types";

type OrderSelection = Pick<
  NormalizedCreateOrderItemParams,
  "productId" | "variationId" | "modifiers"
>;

function isSizeOption(option: NormalizedCreateOrderItemModifierParams): boolean {
  return (
    option.modifierOptionId === regularSizeOptionId || option.modifierOptionId === largeSizeOptionId
  );
}

function hasPresentedSize(item: OrderSelection): boolean {
  return sizePresentationProductIds.has(item.productId) && item.modifiers.some(isSizeOption);
}

export async function resolvePresentedSizes(
  fastify: FastifyInstance,
  items: NormalizedCreateOrderItemParams[],
): Promise<NormalizedCreateOrderItemParams[]> {
  const productIds = [
    ...new Set(
      items
        .flatMap((item) => [item, ...item.components])
        .filter(hasPresentedSize)
        .map(({ productId }) => productId),
    ),
  ];
  if (productIds.length === 0) return items;

  const [variants, includedByProduct] = await Promise.all([
    fastify.db.query.variationsDB.findMany({
      where: (variation, { and, inArray, isNull }) =>
        and(inArray(variation.productId, productIds), isNull(variation.deletedAt)),
      columns: { id: true, productId: true, priceCents: true },
      with: {
        selections: { columns: { variationGroupId: true, variationOptionId: true } },
      },
    }),
    loadIncludedVariationModifiers(fastify, productIds),
  ]);
  const byId = new Map(variants.map((variant) => [variant.id, variant]));
  const largeByKey = new Map(
    variants
      .filter(
        (variant) =>
          selectionForGroup(variant.selections, sizeGroupId) === largeSizeOptionId &&
          selectionForGroup(variant.selections, containerGroupId) === cupOptionId,
      )
      .map((variant) => [
        `${variant.productId}/${variantKeyWithoutSize(variant.selections)}`,
        variant,
      ]),
  );

  function resolve(item: OrderSelection, inCombo: boolean) {
    const receivedSizes = item.modifiers.filter(isSizeOption);
    const [choice] = receivedSizes;
    const base = item.variationId ? byId.get(item.variationId) : undefined;
    if (
      receivedSizes.length !== 1 ||
      !choice ||
      choice.quantity !== 1 ||
      !base ||
      base.productId !== item.productId ||
      selectionForGroup(base.selections, sizeGroupId) !== regularSizeOptionId
    ) {
      throw validation("orderItem.invalidSize", "Choose one size for the selected drink");
    }

    const modifiers = item.modifiers.filter((modifier) => !isSizeOption(modifier));
    if (choice.modifierOptionId === regularSizeOptionId) {
      return { variationId: base.id, modifiers };
    }

    // A can never maps to a Grande variation, even if a stale cart sends it.
    if (selectionForGroup(base.selections, containerGroupId) !== cupOptionId) {
      throw validation(
        "orderItem.sizeUnavailableForContainer",
        "Grande is available only in a cup",
      );
    }
    const large = largeByKey.get(`${item.productId}/${variantKeyWithoutSize(base.selections)}`);
    if (!large) {
      throw validation(
        "orderItem.sizeUnavailableForContainer",
        "Grande is unavailable for this drink",
      );
    }
    if (!inCombo) return { variationId: large.id, modifiers };

    const included = includedByProduct.get(item.productId) ?? [];
    const largeFees = includedModifiersForSelections(included, large.selections).filter(
      (fee) => fee.variationGroupId === sizeGroupId && fee.variationOptionId === largeSizeOptionId,
    );
    for (const { modifierOptionId } of largeFees) {
      const previous = modifiers.find((modifier) => modifier.modifierOptionId === modifierOptionId);
      if (previous && previous.quantity !== 1) {
        throw validation("orderItem.invalidSize", "Choose one size for the selected drink");
      }
      if (!previous) modifiers.push({ modifierOptionId, quantity: 1 });
    }
    // A variation's price is ignored inside a fixed-price combo. Include the
    // upgrade delta here when it is stored in the variation's base price.
    const catalogDelta =
      priceWithIncludedModifiers(large.priceCents, included, large.selections) -
      priceWithIncludedModifiers(base.priceCents, included, base.selections);
    const modifierDelta = largeFees.reduce((sum, fee) => sum + fee.priceCents, 0);
    return {
      variationId: large.id,
      modifiers,
      sizeSurchargeCents: Math.max(0, catalogDelta - modifierDelta),
    };
  }

  function resolveComponent(
    component: NormalizedCreateOrderItemCompoundComponentParams,
  ): NormalizedCreateOrderItemCompoundComponentParams {
    return hasPresentedSize(component) ? { ...component, ...resolve(component, true) } : component;
  }

  return items.map((item) => ({
    ...item,
    ...(hasPresentedSize(item) ? resolve(item, false) : {}),
    components: item.components.map(resolveComponent),
  }));
}
