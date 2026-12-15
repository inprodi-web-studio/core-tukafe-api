import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

type VariationSelection = {
  variationGroupId: string;
  variationOptionId: string;
};

type IncludedModifier = VariationSelection & {
  modifierId: string;
  modifierOptionId: string;
  priceCents: number;
};

type IncludedModifierRow = IncludedModifier & { productId: string };

/**
 * These modifiers are a required part of a variation's price in standalone
 * sales. Combos still charge them through the regular component modifiers.
 */
export async function loadIncludedVariationModifiers(
  fastify: FastifyInstance,
  productIds: readonly string[],
): Promise<Map<string, IncludedModifier[]>> {
  const byProduct = new Map<string, IncludedModifier[]>();
  if (productIds.length === 0) return byProduct;

  const tables = await fastify.db.execute<{ rules: boolean; allowedOptions: boolean }>(sql`
    select
      to_regclass('public.product_modifier_visibility_rule') is not null as rules,
      to_regclass('public.product_modifier_option') is not null as "allowedOptions"
  `);
  const [available] = tables.rows;
  if (!available?.rules) return byProduct;

  const allowedOnly = available.allowedOptions
    ? sql`not exists (
        select 1 from product_modifier_option allowed
        where allowed.product_id = link.product_id and allowed.modifier_id = link.modifier_id
      ) or exists (
        select 1 from product_modifier_option allowed
        where allowed.product_id = link.product_id and allowed.modifier_id = link.modifier_id
          and allowed.modifier_option_id = option.id
      )`
    : null;

  const products = sql.join(
    productIds.map((id) => sql`${id}`),
    sql`, `,
  );
  const { rows } = await fastify.db.execute<IncludedModifierRow>(sql`
    select link.product_id as "productId", modifier.id as "modifierId",
      option.id as "modifierOptionId", option.price_cents as "priceCents",
      rule.variation_group_id as "variationGroupId", rule.variation_option_id as "variationOptionId"
    from product_modifier link
    join modifier on modifier.id = link.modifier_id
    join modifier_option option on option.modifier_id = modifier.id
    join product_modifier_visibility_rule rule on rule.product_id = link.product_id
      and rule.modifier_id = link.modifier_id
    where link.product_id in (${products})
      and not modifier.multi_select and modifier.min_select = 1 and modifier.max_select = 1
      and option.is_default and option.price_cents > 0
      and not exists (
        select 1 from modifier_option alternative
        where alternative.modifier_id = modifier.id and alternative.id <> option.id
      )
      ${allowedOnly ? sql`and (${allowedOnly})` : sql``}
    order by link.product_id, link.sort_order, option.id
  `);

  for (const { productId, ...modifier } of rows) {
    const modifiers = byProduct.get(productId) ?? [];
    modifiers.push(modifier);
    byProduct.set(productId, modifiers);
  }
  return byProduct;
}

export function includedModifiersForSelections(
  modifiers: readonly IncludedModifier[],
  selections: readonly VariationSelection[],
): IncludedModifier[] {
  const matched = new Map<string, IncludedModifier>();
  for (const modifier of modifiers) {
    if (
      selections.some(
        (selection) =>
          selection.variationGroupId === modifier.variationGroupId &&
          selection.variationOptionId === modifier.variationOptionId,
      )
    ) {
      matched.set(modifier.modifierOptionId, modifier);
    }
  }
  return [...matched.values()];
}

export function priceWithIncludedModifiers(
  basePriceCents: number,
  modifiers: readonly IncludedModifier[],
  selections: readonly VariationSelection[],
): number {
  return includedModifiersForSelections(modifiers, selections).reduce(
    (total, modifier) => total + modifier.priceCents,
    basePriceCents,
  );
}
