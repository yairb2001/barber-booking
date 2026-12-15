import { prisma } from "@/lib/prisma";

/**
 * Private services (15.12.2026, Yair): a service only chosen customers may see and book.
 * Stored as a JSON array of customer ids in services.private_customer_ids. A private
 * service is always saved with is_visible=false, so every list that already filters
 * on is_visible hides it by default (fail closed); only the paths that know WHO the
 * customer is (the WhatsApp agent, the booking POST) let the right customers in.
 */
export function parsePrivateIds(raw: string | null | undefined): string[] | null {
  if (!raw) return null;
  try {
    const ids = JSON.parse(raw);
    return Array.isArray(ids) && ids.length ? ids.filter((x): x is string => typeof x === "string") : null;
  } catch { return null; }
}

/** The service's customers allowlist as stored by the admin API: null = not private. */
export function serializePrivateIds(input: unknown): string | null {
  if (!Array.isArray(input)) return null;
  const ids = Array.from(new Set(input.filter((x): x is string => typeof x === "string"))).slice(0, 2000);
  return ids.length ? JSON.stringify(ids) : null;
}

/** Prisma `where` for "services this customer may see": public ones, plus private ones that name him. */
export function serviceVisibleTo(businessId: string, customerId: string | null) {
  return {
    businessId,
    OR: [
      { isVisible: true },
      ...(customerId ? [{ privateCustomerIds: { contains: JSON.stringify(customerId) } }] : []),
    ],
  };
}

/** The customer behind a phone number in this business (null for a stranger). */
export async function customerIdByPhone(businessId: string, phone: string): Promise<string | null> {
  if (!phone) return null;
  const row = await prisma.customer.findFirst({
    where: { businessId, deletedAt: null, OR: [{ phone }, { phone: phone.replace(/^972/, "0") }] },
    select: { id: true },
  }).catch(() => null);
  return row?.id ?? null;
}

/** True when the service is private and this customer is not on its list. */
export async function isPrivateServiceBlocked(businessId: string, serviceId: string, phone: string): Promise<boolean> {
  const svc = await prisma.service.findFirst({ where: { id: serviceId, businessId }, select: { privateCustomerIds: true } });
  const ids = parsePrivateIds(svc?.privateCustomerIds);
  if (!ids) return false;
  const customerId = await customerIdByPhone(businessId, phone);
  return !customerId || !ids.includes(customerId);
}

/** Admin input → stored JSON, keeping only customers that really belong to this business. */
export async function privateIdsFor(input: unknown, businessId: string): Promise<string | null> {
  const raw = serializePrivateIds(input);
  const ids = parsePrivateIds(raw);
  if (!ids) return null;
  const own = await prisma.customer.findMany({ where: { businessId, id: { in: ids } }, select: { id: true } });
  return serializePrivateIds(own.map(c => c.id));
}
