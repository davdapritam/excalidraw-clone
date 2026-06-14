import { NextResponse, type NextRequest } from "next/server";
import { jwtVerify } from "jose";

const SESSION_COOKIE = "canvas_session";
const encodedKey = new TextEncoder().encode(process.env.SESSION_SECRET);

async function hasValidSession(req: NextRequest): Promise<boolean> {
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  if (!token) return false;
  try {
    const { payload } = await jwtVerify(token, encodedKey, {
      algorithms: ["HS256"],
    });
    return typeof payload.userId === "string";
  } catch {
    return false;
  }
}

export default async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const authed = await hasValidSession(req);

  if (pathname === "/login") {
    // Already signed in? Skip the login screen.
    if (authed) return NextResponse.redirect(new URL("/", req.nextUrl));
    return NextResponse.next();
  }

  // Everything else handled by the matcher is protected.
  if (!authed) {
    return NextResponse.redirect(new URL("/login", req.nextUrl));
  }
  return NextResponse.next();
}

// Run on app routes only — skip API routes (they do their own auth checks),
// Next internals, and static assets.
export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|.*\\..*).*)"],
};
