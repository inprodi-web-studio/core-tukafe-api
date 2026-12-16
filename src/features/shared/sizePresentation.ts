import type {
  GuestProductAvailability,
  GuestProductConfiguration,
  GuestProductConfigurationModifierStep,
  GuestProductConfigurationVariationSelection,
  GuestProductListItem,
} from "@features/guest/products/products.types";

// These drinks offer both cans and cups at Regular size.
export const sizePresentationProductIds: ReadonlySet<string> = new Set([
  "cY0rT1pShcLiyRpNcTkCC", // Americano Frío
  "Q3sn4PGpRFcfmq8wW0QLG", // Latte Frío
  "700f5RVhHWet0de8XIoBg", // Tukafe Latte
]);
export const latteCalienteId = "h942NPzk0al2HMVJP11jg";
export const sizeGroupId = "CxAaTrSXQYEE80T4fB2Ee";
export const containerGroupId = "Xv3TMIeXz0o1M5nzOS4P2";
export const cupOptionId = "aq2LYCeczG36v0AiSWY7n";
export const canOptionId = "Mp1RV4EKv6zbGmJSoJcE1";
export const regularSizeOptionId = "2TbZJ0ODIXAFTXrqQBCFH";
export const largeSizeOptionId = "opUa9LhoNGdN8T0ADJ03X";

type Selection = GuestProductConfigurationVariationSelection;

export function selectionForGroup(selections: readonly Selection[], groupId: string) {
  return selections.find((selection) => selection.variationGroupId === groupId)?.variationOptionId;
}

export function variantKeyWithoutSize(selections: readonly Selection[]): string {
  return selections
    .filter((selection) => selection.variationGroupId !== sizeGroupId)
    .map((selection) => `${selection.variationGroupId}:${selection.variationOptionId}`)
    .sort()
    .join("|");
}

function bestAvailability(options: readonly GuestProductAvailability[]): GuestProductAvailability {
  const available = options.filter((option) => option.isAvailable);
  if (available.length === 0) {
    return options[0] ?? { isAvailable: false, reason: "sold_out", maxProducible: 0 };
  }
  return {
    isAvailable: true,
    reason: "available",
    maxProducible: available.some((option) => option.maxProducible === null)
      ? null
      : Math.max(...available.map((option) => option.maxProducible ?? 0)),
  };
}

function groupBySize<T>(
  variants: readonly T[],
  selections: (variant: T) => readonly Selection[],
  needsCup = true,
) {
  const regular: T[] = [];
  const large = new Map<string, T>();
  for (const variant of variants) {
    const selected = selections(variant);
    const size = selectionForGroup(selected, sizeGroupId);
    if (size === regularSizeOptionId) {
      regular.push(variant);
    } else if (
      size === largeSizeOptionId &&
      (!needsCup || selectionForGroup(selected, containerGroupId) === cupOptionId)
    ) {
      large.set(variantKeyWithoutSize(selected), variant);
    }
  }
  return { regular, large };
}

function commonSizeSurcharge<T extends { priceCents: number }>(
  regular: readonly T[],
  large: ReadonlyMap<string, T>,
  key: (variant: T) => string,
  componentFee = 0,
): number | null {
  const prices = new Set<number>();
  for (const variant of regular) {
    const alternative = large.get(key(variant));
    if (alternative) prices.add(alternative.priceCents - variant.priceCents + componentFee);
  }
  const [price = 0] = prices;
  // An installed client uses one displayed surcharge for the size step.
  return prices.size > 1 || price < 0 ? null : price;
}

export function presentCatalogProductSizes(product: GuestProductListItem): GuestProductListItem {
  if (!sizePresentationProductIds.has(product.id)) return product;

  const groups = product.variationGroups;
  if (
    !groups.some((group) => group.id === containerGroupId) ||
    !groups.some((group) => group.id === sizeGroupId)
  ) {
    return product;
  }
  const selections = (variant: GuestProductListItem["variations"][number]) =>
    variant.selections.map(({ group, option }) => ({
      variationGroupId: group.id,
      variationOptionId: option.id,
    }));
  const { regular, large } = groupBySize(product.variations, selections);
  const key = (variant: GuestProductListItem["variations"][number]) =>
    variantKeyWithoutSize(selections(variant));
  if (!regular.length || commonSizeSurcharge(regular, large, key) === null) return product;

  return {
    ...product,
    variationGroups: groups.filter((group) => group.id !== sizeGroupId),
    variations: regular.map((variant) => {
      const alternative = large.get(key(variant));
      return {
        ...variant,
        availability: alternative
          ? bestAvailability([variant.availability, alternative.availability])
          : variant.availability,
        selections: variant.selections.filter(({ group }) => group.id !== sizeGroupId),
      };
    }),
  };
}

export function presentConfigurationSizes(
  configuration: GuestProductConfiguration,
  asCompoundComponent: boolean,
): GuestProductConfiguration {
  const size = configuration.steps.find(
    (step) => step.id === sizeGroupId && step.type === "variation",
  );
  if (size?.type !== "variation") return configuration;

  const sizeWithAvailability = {
    ...size,
    options: size.options.map((option) => ({
      ...option,
      availability: bestAvailability(
        configuration.variations
          .filter((variant) => selectionForGroup(variant.selections, sizeGroupId) === option.id)
          .map((variant) => variant.availability),
      ),
    })),
  };
  const canonicalConfiguration = {
    ...configuration,
    steps: configuration.steps.map((step) => (step === size ? sizeWithAvailability : step)),
  };
  const needsCup = sizePresentationProductIds.has(configuration.product.id);
  const isHotLatteInCombo = asCompoundComponent && configuration.product.id === latteCalienteId;
  if (!needsCup && !isHotLatteInCombo) return canonicalConfiguration;

  const container = configuration.steps.find(
    (step) => step.id === containerGroupId && step.type === "variation",
  );
  if (needsCup && container?.type !== "variation") return canonicalConfiguration;

  const { regular, large } = groupBySize(
    configuration.variations,
    (variant) => variant.selections,
    needsCup,
  );
  if (!regular.length) return canonicalConfiguration;
  const surchargeStep = configuration.steps.find(
    (step) =>
      step.type === "modifier" &&
      step.required &&
      !step.multiSelect &&
      step.minSelect === 1 &&
      step.maxSelect === 1 &&
      step.visibleWhen.length === 1 &&
      step.visibleWhen[0]?.variationGroupId === sizeGroupId &&
      step.visibleWhen[0]?.variationOptionId === largeSizeOptionId &&
      step.options.length === 1 &&
      step.options[0]?.isDefault,
  );
  const componentFee =
    asCompoundComponent && surchargeStep?.type === "modifier"
      ? (surchargeStep.options[0]?.priceCents ?? 0)
      : 0;

  const surcharge = commonSizeSurcharge(
    regular,
    large,
    (variant) => variantKeyWithoutSize(variant.selections),
    componentFee,
  );
  if (surcharge === null) return canonicalConfiguration;

  const sizeStep = (containerOptionId?: string): GuestProductConfigurationModifierStep => {
    const matchingRegular = containerOptionId
      ? regular.filter(
          (variant) =>
            selectionForGroup(variant.selections, containerGroupId) === containerOptionId,
        )
      : regular;
    const matchingLarge = containerOptionId === canOptionId ? [] : [...large.values()];
    return {
      id: containerOptionId ? `${size.id}-${containerOptionId}` : size.id,
      type: "modifier",
      name: size.name,
      label: size.label,
      sortOrder: size.sortOrder,
      required: true,
      minSelect: 1,
      maxSelect: 1,
      multiSelect: false,
      visibleWhen: containerOptionId
        ? [{ variationGroupId: containerGroupId, variationOptionId: containerOptionId }]
        : [],
      options: size.options.flatMap((choice) => {
        const variants = choice.id === largeSizeOptionId ? matchingLarge : matchingRegular;
        const isSupported = choice.id === regularSizeOptionId || choice.id === largeSizeOptionId;
        if (!isSupported || !variants.length) return [];
        return [
          {
            id: choice.id,
            name: choice.name,
            priceCents: choice.id === largeSizeOptionId ? surcharge : 0,
            sortOrder: choice.sortOrder,
            isDefault: false,
            availability: bestAvailability(variants.map((variant) => variant.availability)),
          },
        ];
      }),
    };
  };

  // The installed clients add only modifier amounts to a fixed-price combo.
  const sizeSteps =
    needsCup && container?.type === "variation"
      ? container.options
          .filter((option) => option.id === cupOptionId || option.id === canOptionId)
          .map((option) => sizeStep(option.id))
      : [sizeStep()];

  return {
    ...configuration,
    steps: [
      ...configuration.steps.filter((step) => step.type === "variation" && step.id !== sizeGroupId),
      ...sizeSteps,
      ...configuration.steps.filter(
        (step) => step.type === "modifier" && step.id !== surchargeStep?.id,
      ),
    ],
    variations: regular.map((variant) => {
      const alternative = large.get(variantKeyWithoutSize(variant.selections));
      return {
        ...variant,
        availability: alternative
          ? bestAvailability([variant.availability, alternative.availability])
          : variant.availability,
        selections: variant.selections.filter(
          (selection) => selection.variationGroupId !== sizeGroupId,
        ),
      };
    }),
  };
}
