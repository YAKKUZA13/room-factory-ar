import { ITEM_LABELS, RECIPE_GROUPS, RECIPES, recipeInputs, type Recipe } from '../core/recipes';
import { RAW_RESOURCES } from '../core/types';

function resourceOptions(campaign: boolean): string {
  return RAW_RESOURCES.filter(id => !campaign || id !== 'lithium')
    .map(id => `<option value="${id}">${ITEM_LABELS[id]}</option>`).join('');
}

function recipeOptions(campaign: boolean): string {
  const recipes = Object.entries(RECIPES).filter(([, recipe]) => campaign ? !!recipe.output : !recipe.research);
  const option = ([id, recipe]: [string, Recipe]) => `<option value="${id}">${recipe.label}</option>`;
  return [
    ...recipes.filter(([, recipe]) => !recipe.group).map(option),
    ...Object.entries(RECIPE_GROUPS).map(([group, label]) =>
      `<optgroup label="${label}">${recipes.filter(([, recipe]) => recipe.group === group).map(option).join('')}</optgroup>`),
  ].join('');
}

export const LESSON_RESOURCE = `<option value="ore">${ITEM_LABELS.ore}</option>`;
export const LESSON_RECIPE = `<option value="plate">${RECIPES.plate.label}</option>`;
export const RESOURCE_OPTIONS = resourceOptions(false);
export const RECIPE_OPTIONS = recipeOptions(false);
export const CAMPAIGN_RESOURCE_OPTIONS = resourceOptions(true);
export const CAMPAIGN_RECIPE_OPTIONS = recipeOptions(true);

export function formatRecipeInputs(recipe: Recipe): string {
  return recipeInputs(recipe).map(([item, quantity]) => `${ITEM_LABELS[item]}${quantity > 1 ? ` × ${quantity}` : ''}`).join(' + ');
}
