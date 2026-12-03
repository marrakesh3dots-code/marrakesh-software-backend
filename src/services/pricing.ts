import { istDate } from '../utils/dates';

/** Price in force on a date: the variant's own price, else the promotion, else the regular price. Null means not configured. */
export function effectivePrice(service: any, variant?: any, date = istDate()): number | null {
  if (variant && variant.price !== null && variant.price !== undefined) return variant.price;
  const promo = service.promoPrice !== null && service.promoPrice !== undefined && (!service.promoFrom || service.promoFrom <= date) && (!service.promoTo || service.promoTo >= date);
  return promo ? service.promoPrice : (service.price ?? null);
}
