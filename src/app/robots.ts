import type { MetadataRoute } from "next";

// Confirm screens hold a real slot while open, so crawlers stay out of them.
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", disallow: ["/admin", "/book/confirm", "/*/book/confirm"] } };
}
