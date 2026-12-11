import { describe, expect, it } from "vitest";
import { freeDrinkProgressResponseSchema } from "@features/customer/rewards/freeDrinkProgress/freeDrinkProgress.schemas";
import { applyFreeDrinkPromotion, buildPromotionStateSnapshot } from "./orders.promotions";
import { orderPromotionSchema } from "./orders.schemas";
import type { OrderPromotionState } from "./orders.types";
import type { PreparedOrderItem } from "./orders.validators";

const originalFullCard: OrderPromotionState = { progressCount: 4, candidateProductIds: ["latte"] };

function buy({
  state,
  quantity = 1,
  redeem = 0,
  product = "latte",
  eligible = true,
  fivePaidEnabled = true,
  manualRedemption = true,
}: {
  state?: OrderPromotionState;
  quantity?: number;
  redeem?: number;
  product?: string;
  eligible?: boolean;
  fivePaidEnabled?: boolean;
  manualRedemption?: boolean;
} = {}) {
  const item: PreparedOrderItem = {
    item: {
      id: "drink-line",
      productId: product,
      productName: product,
      unitId: "piece",
      unitName: "Pieza",
      unitAbbreviation: "pza",
      unitPrecision: 0,
      quantity,
      unitPriceCents: 5800,
      subtotalCents: 5000 * quantity,
      taxesCents: 800 * quantity,
      grandTotalCents: 5800 * quantity,
    },
    compoundComponents: [],
    modifiers: [],
    taxes: [
      {
        orderItemId: "drink-line",
        taxId: "iva",
        taxName: "IVA",
        taxRate: 1600,
        taxAmountCents: 800 * quantity,
      },
    ],
    workOrderSnapshot: { productKitchenName: product, variationSelections: [], modifiers: [] },
    isPromotionEligible: eligible,
    isCashbackEligible: true,
    productCategoryId: "drinks",
    productCategoryIds: ["drinks"],
    sourceClientItemId: "client-drink-line",
    requestedRedeemFreeUnits: redeem,
    lineType: "paid",
    displayUnitPriceCents: 5800,
  };

  return applyFreeDrinkPromotion({
    fivePaidEnabled,
    state,
    options: { manualRedemption, splitMixedLines: manualRedemption },
    preparedPayload: {
      items: [item],
      subtotalCents: item.item.subtotalCents,
      taxesCents: item.item.taxesCents,
      grandTotalCents: item.item.grandTotalCents,
    },
  });
}

describe("free drink rollout", () => {
  it("keeps the original rule before activation and honors a completed card afterwards", () => {
    const originalOrder = buy({ quantity: 4, fivePaidEnabled: false });
    expect(originalOrder.nextState).toMatchObject(originalFullCard);
    expect(originalOrder.nextState.usesFivePaidCycle).toBe(false);

    const pendingReward = buildPromotionStateSnapshot(originalOrder.nextState, true);
    expect(pendingReward.progress).toMatchObject({
      progressCount: 4,
      requiredPaidDrinks: 4,
      eligibleForFreeDrink: true,
      candidateProductIds: ["latte"],
    });

    const stillPending = buy({ state: originalOrder.nextState, product: "mocha" });
    expect(stillPending.promotion.progress).toMatchObject({
      progressCount: 4,
      requiredPaidDrinks: 4,
      eligibleForFreeDrink: true,
    });

    const redemption = buy({ state: originalOrder.nextState, redeem: 1 });
    expect(redemption.promotion).toMatchObject({ code: "BUY4_GET1", discountCents: 5800 });
    expect(redemption.nextState).toMatchObject({
      progressCount: 0,
      usesFivePaidCycle: true,
      candidateProductIds: [],
    });
    expect(buy({ state: redemption.nextState, quantity: 4 }).promotion.progress).toMatchObject({
      progressCount: 4,
      requiredPaidDrinks: 5,
      eligibleForFreeDrink: false,
    });
  });

  it.each([0, 1, 2, 3])("preserves %i existing stamps towards the new goal", (progressCount) => {
    const state = { progressCount, candidateProductIds: progressCount ? ["latte"] : [] };
    const progress = buildPromotionStateSnapshot(state, true).progress;
    expect(progress).toMatchObject({
      ...state,
      requiredPaidDrinks: 5,
      eligibleForFreeDrink: false,
    });
  });

  it("requires a fifth paid drink before applying the reward and discounts the sixth", () => {
    const atFour = buy({ quantity: 4, redeem: 1 });
    expect(atFour.promotion.discountCents).toBe(0);
    const atFive = buy({ state: atFour.nextState });
    const { progress } = orderPromotionSchema.parse(atFive.promotion);
    expect(freeDrinkProgressResponseSchema.parse(progress)).toMatchObject({
      progressCount: 5,
      requiredPaidDrinks: 5,
      eligibleForFreeDrink: true,
    });

    const atSix = buy({ state: atFive.nextState, redeem: 1 });
    expect(atSix.payload.grandTotalCents).toBe(0);
    expect(atSix.promotion.code).toBe("BUY5_GET1");
    expect(atSix.nextState.progressCount).toBe(0);
  });

  it("supports five paid units and one free unit in the same line", () => {
    const { payload, promotion, nextState } = buy({ quantity: 6, redeem: 1 });
    expect(
      payload.items.map(({ item }) => [item.quantity, item.freeUnits, item.promotionCode]),
    ).toEqual([
      [5, 0, null],
      [1, 1, "BUY5_GET1"],
    ]);
    expect(payload.grandTotalCents).toBe(5 * 5800);
    expect(promotion.discountCents).toBe(5800);
    expect(nextState.progressCount).toBe(0);
  });

  it("recognizes the new threshold for older clients with automatic redemption", () => {
    const result = buy({ quantity: 6, manualRedemption: false });
    expect(result.promotion.appliedItems).toMatchObject([{ freeUnits: 1 }]);
    expect(result.payload.grandTotalCents).toBe(5 * 5800);
  });

  it("preserves the welcome drink and activates the five-drink cycle after its use", () => {
    const state = {
      progressCount: 0,
      candidateProductIds: [],
      legacyFreeDrinkGrantedAt: new Date(),
    };
    const nonEligible = buy({ state, product: "cake", eligible: false, redeem: 1 });
    expect(nonEligible.promotion.progress.rewardMode).toBe("legacy");
    expect(nonEligible.promotion.progress.requiredPaidDrinks).toBe(4);
    expect(nonEligible.promotion.discountCents).toBe(0);

    const redeemed = buy({ state, product: "mocha", redeem: 1 });
    expect(redeemed.promotion.discountCents).toBe(5800);
    expect(redeemed.promotion.progress).toMatchObject({
      progressCount: 0,
      requiredPaidDrinks: 5,
      legacyFreeDrinkPending: false,
      eligibleForFreeDrink: false,
    });
    expect(redeemed.nextState.legacyFreeDrinkRedeemedAt).toBeInstanceOf(Date);
  });

  it("retains five-stamp cycles even if activation is later turned off", () => {
    const { nextState } = buy({ quantity: 5 });
    expect(buildPromotionStateSnapshot(nextState, false).progress).toMatchObject({
      progressCount: 5,
      requiredPaidDrinks: 5,
      eligibleForFreeDrink: true,
    });
  });
});
