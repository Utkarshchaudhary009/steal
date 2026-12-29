import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { isClerkConfigured } from "@/lib/clerk/env";
import { isSupabaseConfigured } from "@/lib/supabase/env";

const isApiKeysRoute = createRouteMatcher(["/api-keys(.*)"]);

const NOT_FOUND_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex" />
    <title>404 · Not found</title>
    <style>
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f6f2ea; color: #181614; font-family: system-ui, -apple-system, sans-serif; }
      main { text-align: center; padding: 24px; }
      h1 { margin: 0; font-size: 28px; letter-spacing: -0.02em; }
      p { margin: 8px 0 20px; font-size: 14px; color: #575045; }
      a { display: inline-flex; align-items: center; min-height: 44px; padding: 0 20px; border-radius: 9999px; background: #181614; color: #fbf8f2; font-size: 14px; font-weight: 600; text-decoration: none; }
    </style>
  </head>
  <body>
    <main>
      <h1>404</h1>
      <p>This page could not be found.</p>
      <a href="/">Back to Steal</a>
    </main>
  </body>
</html>`;

function notFoundResponse(req: Request): NextResponse {
  const acceptsHtml = (req.headers.get("accept") ?? "").includes("text/html");
  const isRsc = req.headers.has("rsc");
  if (acceptsHtml && !isRsc) {
    return new NextResponse(NOT_FOUND_HTML, {
      status: 404,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "private, no-store",
        Vary: "Accept, Cookie, RSC",
      },
    });
  }
  return new NextResponse("Not Found", {
    status: 404,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "private, no-store",
      Vary: "Accept, Cookie, RSC",
    },
  });
}

const withClerk = clerkMiddleware(async (auth, req) => {
  if (isApiKeysRoute(req)) {
    if (!isSupabaseConfigured()) {
      return notFoundResponse(req);
    }
    const { userId } = await auth();
    if (!userId) {
      return notFoundResponse(req);
    }
  }
});

export default function proxy(
  req: Parameters<typeof withClerk>[0],
  evt: Parameters<typeof withClerk>[1],
) {
  if (!isClerkConfigured()) {
    if (isApiKeysRoute(req)) {
      return notFoundResponse(req);
    }
    return NextResponse.next();
  }
  return withClerk(req, evt);
}

export const config = {
  matcher: [
    "/((?!_next|SKILL\\.md$|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
