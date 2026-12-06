import { ImageResponse } from "next/og";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { ICON_SIZES, iconSource } from "@/lib/app-icon";

/**
 * The business's icon (its dedicated one, else its logo) as a square app icon (app-icon.ts), at 180 / 192 / 512.
 * Public like the logo itself. No logo, or one we can't draw: the Chator icon.
 */
export async function GET(req: Request, { params }: { params: { businessId: string; size: string } }) {
  const size = Number(params.size);
  const chator = size === 180 ? "/chator/apple-touch-icon.png" : size >= 512 ? "/chator/icon-512.png" : "/chator/icon-192.png";
  // A relative Location: behind the proxy req.url is the container's own address.
  const fallback = () => new NextResponse(null, { status: 307, headers: { Location: chator } });
  if (!(ICON_SIZES as readonly number[]).includes(size)) return fallback();
  const b = await prisma.business.findUnique({ where: { id: params.businessId }, select: { logoUrl: true, settings: true } }).catch(() => null);
  const src = b && iconSource(b);
  if (!src) return fallback();
  try {
    const res = await fetch(new URL(src, req.url));
    const type = res.headers.get("content-type") || "";
    if (!res.ok || !/^image\/(png|jpe?g|gif)/.test(type)) return fallback(); // what the renderer reads
    const data = `data:${type};base64,${Buffer.from(await res.arrayBuffer()).toString("base64")}`;
    return new ImageResponse(
      (
        <div style={{ width: "100%", height: "100%", display: "flex", background: "#ffffff" }}>
          {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text */}
          <img src={data} width={size} height={size} style={{ objectFit: "contain" }} />
        </div>
      ),
      { width: size, height: size, headers: { "Cache-Control": "public, max-age=604800, immutable" } },
    );
  } catch (e) {
    console.error("[app-icon]", e);
    return fallback();
  }
}
