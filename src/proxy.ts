import { clerkMiddleware } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { isClerkConfigured } from "@/lib/clerk/env";

const withClerk = clerkMiddleware();

export default function proxy(
  req: Parameters<typeof withClerk>[0],
  evt: Parameters<typeof withClerk>[1],
) {
  if (!isClerkConfigured()) return NextResponse.next();
  return withClerk(req, evt);
}

export const config = {
  matcher: [
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
