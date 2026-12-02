// Readable booking URLs, e.g. /book/usa-to-india/document-services/express-shipping
// or /book/india-to-usa/air-cargo/21-44-kg/fedex

export const DIRECTION_SLUG = { US_TO_IN: "usa-to-india", IN_TO_US: "india-to-usa" };

export const slugify = (text) =>
  String(text || "")
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

// "21-44 kg (per kg)" -> "21-44-kg"
export const tierSlug = (tier) =>
  slugify(String(tier?.tier_name || "").replace(/\s*\(per kg\)\s*$/i, "")) || `option-${tier?.id}`;

export const subServiceSlug = (sub) => slugify(sub?.name) || `item-${sub?.id}`;

// service required; tier and sub-service are added when chosen.
export function bookingPath(service, tier, sub) {
  const parts = [DIRECTION_SLUG[service.route_direction] || "usa-to-india", service.slug];
  if (tier) {
    parts.push(tierSlug(tier));
    if (sub) parts.push(subServiceSlug(sub));
  }
  return `/book/${parts.join("/")}`;
}
