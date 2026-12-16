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
  latteCalienteId,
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

// Old carts can still carry these real modifier options after the prices
// move to their variations. Keep their historical records intact.
const legacySizeOptionsByProduct = new Map([
  [latteCalienteId, "QPja3IZGTmD1y2guBQLQV"],
  ["Q3sn4PGpRFcfmq8wW0QLG", "EuH8YFVNDWMqnyHnR2SS0"], // Latte Frío
  ["QwAAkxbzVv0KgT667GiIC", "DWECXkMUI7pAL3E7PCIK4"], // Capuccino
]);

function supportsPresentedSize(productId: string, inCombo: boolean): boolean {
  return sizePresentationProductIds.has(productId) || (inCombo && productId === latteCalienteId);
}

function hasPresentedSize(item: OrderSelection, inCombo: boolean): boolean {
  return supportsPresentedSize(item.productId, inCombo) && item.modifiers.some(isSizeOption);
}

function needsResolution(item: OrderSelection, inCombo: boolean): boolean {
  const legacyOption = legacySizeOptionsByProduct.get(item.productId);
  return (
    hasPresentedSize(item, inCombo) ||
    (inCombo && supportsPresentedSize(item.productId, true) && Boolean(item.variationId)) ||
    Boolean(
      legacyOption && item.modifiers.some((modifier) => modifier.modifierOptionId === legacyOption),
    )
  );
}

export async function resolvePresentedSizes(
  fastify: FastifyInstance,
  items: NormalizedCreateOrderItemParams[],
): Promise<NormalizedCreateOrderItemParams[]> {
  const productIds = [
    ...new Set(
      items.flatMap((item) => [
        ...(needsResolution(item, false) ? [item.productId] : []),
        ...item.components
          .filter((component) => needsResolution(component, true))
          .map(({ productId }) => productId),
      ]),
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
  type Variant = (typeof variants)[number];
  const variantKey = (variant: Variant) =>
    `${variant.productId}/${variantKeyWithoutSize(variant.selections)}`;
  const variantSize = (variant: Variant) => selectionForGroup(variant.selections, sizeGroupId);
  const canOrderLarge = (variant: Variant) =>
    !sizePresentationProductIds.has(variant.productId) ||
    selectionForGroup(variant.selections, containerGroupId) === cupOptionId;

  const byId = new Map(variants.map((variant) => [variant.id, variant]));
  const regularByKey = new Map(
    variants
      .filter((variant) => variantSize(variant) === regularSizeOptionId)
      .map((variant) => [variantKey(variant), variant]),
  );
  const largeByKey = new Map(
    variants
      .filter((variant) => variantSize(variant) === largeSizeOptionId && canOrderLarge(variant))
      .map((variant) => [variantKey(variant), variant]),
  );

  function resolve(item: OrderSelection, inCombo: boolean) {
    const source = item.variationId ? byId.get(item.variationId) : undefined;
    const presented = hasPresentedSize(item, inCombo);
    let selected = source?.productId === item.productId ? source : undefined;
    let modifiers = item.modifiers;

    if (presented) {
      const choices = modifiers.filter(isSizeOption);
      const [choice] = choices;
      if (
        choices.length !== 1 ||
        !choice ||
        choice.quantity !== 1 ||
        !selected ||
        variantSize(selected) !== regularSizeOptionId
      ) {
        throw validation("orderItem.invalidSize", "Choose one size for the selected drink");
      }

      if (choice.modifierOptionId === largeSizeOptionId) {
        selected = largeByKey.get(variantKey(selected));
        if (!selected) {
          throw validation(
            "orderItem.sizeUnavailableForContainer",
            "Grande is available only in a cup",
          );
        }
      }
      modifiers = modifiers.filter((modifier) => !isSizeOption(modifier));
    }

    if (!selected || variantSize(selected) !== largeSizeOptionId) {
      return { variationId: item.variationId, modifiers };
    }
    const included = includedByProduct.get(item.productId) ?? [];
    const sizeFees = includedModifiersForSelections(included, selected.selections).filter(
      (fee) => fee.variationGroupId === sizeGroupId && fee.variationOptionId === largeSizeOptionId,
    );
    const legacyOption = legacySizeOptionsByProduct.get(item.productId);
    if (legacyOption && !sizeFees.some((fee) => fee.modifierOptionId === legacyOption)) {
      const oldChoices = modifiers.filter((modifier) => modifier.modifierOptionId === legacyOption);
      if (oldChoices.length > 1 || oldChoices.some((choice) => choice.quantity !== 1)) {
        throw validation("orderItem.invalidSize", "Choose one size for the selected drink");
      }
      modifiers = modifiers.filter((modifier) => modifier.modifierOptionId !== legacyOption);
    }
    if (!inCombo || !supportsPresentedSize(item.productId, true)) {
      return { variationId: selected.id, modifiers };
    }
    if (!canOrderLarge(selected)) {
      throw validation(
        "orderItem.sizeUnavailableForContainer",
        "Grande is available only in a cup",
      );
    }

    modifiers = [...modifiers];
    for (const { modifierOptionId } of sizeFees) {
      const previous = modifiers.find((modifier) => modifier.modifierOptionId === modifierOptionId);
      if (previous && previous.quantity !== 1) {
        throw validation("orderItem.invalidSize", "Choose one size for the selected drink");
      }
      if (!previous) modifiers.push({ modifierOptionId, quantity: 1 });
    }

    // The combo covers the Regular price. Calculate only the price difference
    // charged outside the modifier subtotal, including with a legacy cart.
    const regular = regularByKey.get(variantKey(selected));
    const catalogDelta = regular
      ? priceWithIncludedModifiers(selected.priceCents, included, selected.selections) -
        priceWithIncludedModifiers(regular.priceCents, included, regular.selections)
      : 0;
    const modifierDelta = sizeFees.reduce((sum, fee) => sum + fee.priceCents, 0);
    return {
      variationId: selected.id,
      modifiers,
      sizeSurchargeCents: Math.max(0, catalogDelta - modifierDelta),
    };
  }

  function resolveComponent(
    component: NormalizedCreateOrderItemCompoundComponentParams,
  ): NormalizedCreateOrderItemCompoundComponentParams {
    return needsResolution(component, true)
      ? { ...component, ...resolve(component, true) }
      : component;
  }

  return items.map((item) => ({
    ...item,
    ...(needsResolution(item, false) ? resolve(item, false) : {}),
    components: item.components.map(resolveComponent),
  }));
}
